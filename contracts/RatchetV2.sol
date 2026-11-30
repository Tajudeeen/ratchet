// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20V2 {
    function balanceOf(address account) external view returns (uint256);
}

interface IERC1271 {
    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4 magicValue);
}

/// @title Ratchet v2
/// @notice Immutable, scoped ERC-20 payment sessions over unreserved shared liquidity.
/// @dev Exact-transfer tokens only. Designed for EVM Shanghai.
contract RatchetV2 {
    struct Session {
        uint128 perCallCap;
        uint128 totalCap;
        uint128 spent;
        uint48 validAfter;
        uint48 validBefore;
        bool revoked;
        bool payeeRestricted;
        address agent;
    }

    struct Payment {
        bytes32 sessionId;
        address agent;
        address payee;
        uint256 amount;
        bytes32 paymentId;
        uint256 deadline;
    }

    bytes32 public constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant PAYMENT_TYPEHASH =
        keccak256("Payment(bytes32 sessionId,address agent,address payee,uint256 amount,bytes32 paymentId,uint256 deadline)");
    bytes32 private constant NAME_HASH = keccak256("Ratchet");
    bytes32 private constant VERSION_HASH = keccak256("2");
    bytes4 private constant ERC1271_MAGICVALUE = 0x1626ba7e;
    uint256 private constant SECP256K1N_DIV_2 =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    address public immutable token;
    uint256 private immutable initialChainId;
    bytes32 private immutable initialDomainSeparator;

    address public owner;
    address public pendingOwner;
    address public guardian;
    bool public paused;
    uint256 public remainingBudget;

    mapping(bytes32 => Session) public sessions;
    mapping(bytes32 => mapping(address => bool)) public allowedPayees;
    mapping(bytes32 => mapping(bytes32 => bool)) public usedPaymentIds;

    uint256 private lockStatus = 1;

    event OwnershipTransferStarted(address indexed previousOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event GuardianChanged(address indexed previousGuardian, address indexed newGuardian);
    event Paused(address indexed account);
    event Unpaused(address indexed account);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event SurplusSynchronized(uint256 amount);
    event SurplusRecovered(address indexed to, uint256 amount);
    event SessionGranted(
        bytes32 indexed sessionId,
        address indexed agent,
        uint256 perCallCap,
        uint256 totalCap,
        uint256 validAfter,
        uint256 validBefore,
        bool payeeRestricted
    );
    event SessionRevoked(bytes32 indexed sessionId);
    event PayeeAllowed(bytes32 indexed sessionId, address indexed payee, bool allowed);
    event PaymentSettled(
        bytes32 indexed sessionId,
        bytes32 indexed paymentId,
        address indexed payee,
        address agent,
        address relayer,
        uint256 amount
    );

    error NotOwner();
    error NotOwnerOrGuardian();
    error NotPendingOwner();
    error ZeroAddress();
    error ZeroId();
    error BadAmount();
    error BadWindow();
    error PausedError();
    error NotPaused();
    error SessionAlreadyExists(bytes32 sessionId);
    error SessionNotFound(bytes32 sessionId);
    error SessionRevokedError(bytes32 sessionId);
    error SessionNotActive(bytes32 sessionId);
    error CapExceeded(uint256 requested, uint256 available);
    error BudgetExhausted(uint256 requested, uint256 available);
    error PaymentAlreadySettled(bytes32 sessionId, bytes32 paymentId);
    error RecipientNotAllowed(bytes32 sessionId, address payee);
    error BadSignature();
    error TokenCallFailed();
    error NonExactTransfer(uint256 expected, uint256 actual);
    error AccountingInvariant(uint256 accounted, uint256 actualBalance);
    error Reentrancy();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (lockStatus != 1) revert Reentrancy();
        lockStatus = 2;
        _;
        lockStatus = 1;
    }

    constructor(address token_, address guardian_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = token_;
        owner = msg.sender;
        guardian = guardian_;
        initialChainId = block.chainid;
        initialDomainSeparator = _buildDomainSeparator();
        emit OwnershipTransferred(address(0), msg.sender);
        emit GuardianChanged(address(0), guardian_);
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return block.chainid == initialChainId ? initialDomainSeparator : _buildDomainSeparator();
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        address previous = owner;
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnershipTransferred(previous, msg.sender);
    }

    function setGuardian(address newGuardian) external onlyOwner {
        address previous = guardian;
        guardian = newGuardian;
        emit GuardianChanged(previous, newGuardian);
    }

    function pause() external {
        if (msg.sender != owner && msg.sender != guardian) revert NotOwnerOrGuardian();
        if (paused) revert PausedError();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        if (!paused) revert NotPaused();
        paused = false;
        emit Unpaused(msg.sender);
    }

    function fund(uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert BadAmount();
        uint256 beforeBalance = _balance();
        _safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = _balance() - beforeBalance;
        if (received != amount) revert NonExactTransfer(amount, received);
        remainingBudget += received;
        _assertAccounting();
        emit Funded(msg.sender, received);
    }

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert BadAmount();
        if (amount > remainingBudget) revert BudgetExhausted(amount, remainingBudget);
        remainingBudget -= amount;
        _transferExact(to, amount);
        _assertAccounting();
        emit Withdrawn(to, amount);
    }

    /// @notice Incorporate every directly transferred surplus token into the shared budget.
    function syncSurplus() external onlyOwner nonReentrant returns (uint256 surplus) {
        uint256 actual = _balance();
        if (actual < remainingBudget) revert AccountingInvariant(remainingBudget, actual);
        surplus = actual - remainingBudget;
        if (surplus == 0) revert BadAmount();
        remainingBudget = actual;
        emit SurplusSynchronized(surplus);
    }

    /// @notice Recover unaccounted direct transfers without reducing the shared budget.
    function recoverSurplus(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert BadAmount();
        uint256 actual = _balance();
        if (actual < remainingBudget) revert AccountingInvariant(remainingBudget, actual);
        uint256 surplus = actual - remainingBudget;
        if (amount > surplus) revert BudgetExhausted(amount, surplus);
        _transferExact(to, amount);
        _assertAccounting();
        emit SurplusRecovered(to, amount);
    }

    function grantSession(
        bytes32 sessionId,
        address agent,
        uint128 perCallCap,
        uint128 totalCap,
        uint48 validAfter,
        uint48 validBefore,
        bool payeeRestricted
    ) external onlyOwner {
        if (sessionId == bytes32(0)) revert ZeroId();
        if (agent == address(0)) revert ZeroAddress();
        if (sessions[sessionId].agent != address(0)) revert SessionAlreadyExists(sessionId);
        if (perCallCap == 0 || totalCap == 0 || perCallCap > totalCap) revert BadAmount();
        if (validBefore <= validAfter || validBefore <= block.timestamp) revert BadWindow();

        sessions[sessionId] = Session({
            perCallCap: perCallCap,
            totalCap: totalCap,
            spent: 0,
            validAfter: validAfter,
            validBefore: validBefore,
            revoked: false,
            payeeRestricted: payeeRestricted,
            agent: agent
        });
        emit SessionGranted(sessionId, agent, perCallCap, totalCap, validAfter, validBefore, payeeRestricted);
    }

    function revoke(bytes32 sessionId) external onlyOwner {
        Session storage session = _session(sessionId);
        if (session.revoked) revert SessionRevokedError(sessionId);
        session.revoked = true;
        emit SessionRevoked(sessionId);
    }

    function setPayeeAllowed(bytes32 sessionId, address payee, bool allowed) external onlyOwner {
        Session storage session = _session(sessionId);
        if (!session.payeeRestricted) revert RecipientNotAllowed(sessionId, payee);
        if (payee == address(0)) revert ZeroAddress();
        allowedPayees[sessionId][payee] = allowed;
        emit PayeeAllowed(sessionId, payee, allowed);
    }

    function spend(Payment calldata payment, bytes calldata signature) external nonReentrant {
        if (paused) revert PausedError();
        if (payment.paymentId == bytes32(0)) revert ZeroId();
        if (payment.payee == address(0)) revert ZeroAddress();

        Session storage session = _session(payment.sessionId);
        if (session.revoked) revert SessionRevokedError(payment.sessionId);
        if (
            block.timestamp < session.validAfter || block.timestamp > session.validBefore
                || block.timestamp > payment.deadline
        ) revert SessionNotActive(payment.sessionId);
        if (payment.agent != session.agent) revert BadSignature();
        if (usedPaymentIds[payment.sessionId][payment.paymentId]) {
            revert PaymentAlreadySettled(payment.sessionId, payment.paymentId);
        }
        if (payment.amount == 0 || payment.amount > session.perCallCap) {
            revert CapExceeded(payment.amount, session.perCallCap);
        }
        uint256 availableForSession = uint256(session.totalCap) - uint256(session.spent);
        if (payment.amount > availableForSession) revert CapExceeded(payment.amount, availableForSession);
        if (payment.amount > remainingBudget) revert BudgetExhausted(payment.amount, remainingBudget);
        if (session.payeeRestricted && !allowedPayees[payment.sessionId][payment.payee]) {
            revert RecipientNotAllowed(payment.sessionId, payment.payee);
        }

        bytes32 digest = _paymentDigest(payment);
        if (!_isValidSignature(session.agent, digest, signature)) revert BadSignature();

        usedPaymentIds[payment.sessionId][payment.paymentId] = true;
        session.spent += uint128(payment.amount);
        remainingBudget -= payment.amount;

        _transferExact(payment.payee, payment.amount);
        _assertAccounting();
        emit PaymentSettled(
            payment.sessionId,
            payment.paymentId,
            payment.payee,
            payment.agent,
            msg.sender,
            payment.amount
        );
    }

    function isSessionActive(bytes32 sessionId) external view returns (bool) {
        Session storage session = sessions[sessionId];
        return session.agent != address(0) && !session.revoked && block.timestamp >= session.validAfter
            && block.timestamp <= session.validBefore;
    }

    function sessionAvailable(bytes32 sessionId) external view returns (uint256) {
        Session storage session = sessions[sessionId];
        if (session.agent == address(0)) return 0;
        return uint256(session.totalCap) - uint256(session.spent);
    }

    function accountedInvariant() external view returns (bool) {
        return remainingBudget <= _balance();
    }

    function hashPayment(Payment calldata payment) external view returns (bytes32) {
        return _paymentDigest(payment);
    }

    function _session(bytes32 sessionId) private view returns (Session storage session) {
        session = sessions[sessionId];
        if (session.agent == address(0)) revert SessionNotFound(sessionId);
    }

    function _paymentDigest(Payment calldata payment) private view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                PAYMENT_TYPEHASH,
                payment.sessionId,
                payment.agent,
                payment.payee,
                payment.amount,
                payment.paymentId,
                payment.deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
    }

    function _isValidSignature(address signer, bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (signer.code.length != 0) {
            (bool ok, bytes memory result) = signer.staticcall(
                abi.encodeCall(IERC1271.isValidSignature, (digest, signature))
            );
            return ok && result.length >= 32 && abi.decode(result, (bytes4)) == ERC1271_MAGICVALUE;
        }
        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v != 27 && v != 28) return false;
        if (uint256(s) > SECP256K1N_DIV_2 || s == bytes32(0)) return false;
        address recovered = ecrecover(digest, v, r, s);
        return recovered != address(0) && recovered == signer;
    }

    function _buildDomainSeparator() private view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
    }

    function _balance() private view returns (uint256 balance) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeCall(IERC20V2.balanceOf, (address(this))));
        if (!ok || data.length < 32) revert TokenCallFailed();
        balance = abi.decode(data, (uint256));
    }

    function _balanceOf(address account) private view returns (uint256 balance) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeCall(IERC20V2.balanceOf, (account)));
        if (!ok || data.length < 32) revert TokenCallFailed();
        balance = abi.decode(data, (uint256));
    }

    function _safeTransfer(address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenCallFailed();
    }

    function _safeTransferFrom(address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", from, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenCallFailed();
    }

    function _transferExact(address to, uint256 amount) private {
        uint256 beforeBalance = _balanceOf(to);
        _safeTransfer(to, amount);
        uint256 received = _balanceOf(to) - beforeBalance;
        if (received != amount) revert NonExactTransfer(amount, received);
    }

    function _assertAccounting() private view {
        uint256 actual = _balance();
        if (remainingBudget > actual) revert AccountingInvariant(remainingBudget, actual);
    }
}
