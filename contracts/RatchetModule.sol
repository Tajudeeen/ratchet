// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IExecutorModule {
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        returns (bool success);
}

interface IERC20Module {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IERC1271Module {
    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4 magicValue);
}

/// @title Ratchet Safe module
/// @notice Scoped, expiring, revocable ERC-20 spend sessions for a Safe, with no custody.
/// @dev Install on an existing Safe. Funds never leave the Safe except through a
///      signed, capped payment. Every settlement verifies an exact balance delta,
///      so false-return, fee-on-transfer, and partial tokens fail atomically.
///      EVM target: Shanghai.
contract RatchetModule {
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

    /// @notice Safe (or compatible executor) that owns this module.
    address public immutable executor;
    /// @notice ERC-20 the module is allowed to move. The only target it can call.
    address public immutable token;

    bool public paused;

    mapping(bytes32 => Session) public sessions;
    mapping(bytes32 => mapping(address => bool)) public allowedPayees;
    mapping(bytes32 => mapping(bytes32 => bool)) public usedPaymentIds;

    uint256 private lockStatus = 1;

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
    event Paused(address indexed account);
    event Unpaused(address indexed account);
    event PaymentSettled(
        bytes32 indexed sessionId,
        bytes32 indexed paymentId,
        address indexed payee,
        address agent,
        address relayer,
        uint256 amount
    );

    error NotExecutor();
    error ZeroAddress();
    error ZeroId();
    error BadWindow();
    error BadSessionConfig();
    error PausedError();
    error SessionAlreadyExists(bytes32 sessionId);
    error SessionNotFound(bytes32 sessionId);
    error SessionRevokedError(bytes32 sessionId);
    error SessionNotActive(bytes32 sessionId);
    error CapExceeded(uint256 requested, uint256 available);
    error PaymentAlreadySettled(bytes32 sessionId, bytes32 paymentId);
    error RecipientNotAllowed(bytes32 sessionId, address payee);
    error BadSignature();
    error InsufficientBalance(uint256 requested, uint256 available);
    error ModuleCallFailed();
    error TokenCallFailed();
    error NonExactTransfer(uint256 expected, uint256 actual);
    error Reentrancy();

    modifier onlyExecutor() {
        if (msg.sender != executor) revert NotExecutor();
        _;
    }

    modifier nonReentrant() {
        if (lockStatus != 1) revert Reentrancy();
        lockStatus = 2;
        _;
        lockStatus = 1;
    }

    constructor(address executor_, address token_) {
        if (executor_ == address(0) || token_ == address(0)) revert ZeroAddress();
        executor = executor_;
        token = token_;
    }

    // ---------------------------------------------------------------------
    // Administration (only through the Safe)
    // ---------------------------------------------------------------------

    /// @notice Create a session once. Sessions cannot be overwritten, regranted, or revived.
    function grantSession(
        bytes32 sessionId,
        address agent,
        uint256 perCallCap,
        uint256 totalCap,
        uint256 validAfter,
        uint256 validBefore,
        bool payeeRestricted
    ) external onlyExecutor {
        if (sessionId == bytes32(0)) revert ZeroId();
        if (agent == address(0)) revert ZeroAddress();
        if (sessions[sessionId].agent != address(0)) revert SessionAlreadyExists(sessionId);
        if (totalCap == 0 || perCallCap == 0 || perCallCap > totalCap) revert BadSessionConfig();
        if (validBefore <= validAfter) revert BadWindow();
        if (perCallCap > type(uint128).max || totalCap > type(uint128).max) revert BadSessionConfig();
        if (validAfter > type(uint48).max || validBefore > type(uint48).max) revert BadWindow();

        sessions[sessionId] = Session({
            perCallCap: uint128(perCallCap),
            totalCap: uint128(totalCap),
            spent: 0,
            validAfter: uint48(validAfter),
            validBefore: uint48(validBefore),
            revoked: false,
            payeeRestricted: payeeRestricted,
            agent: agent
        });

        emit SessionGranted(
            sessionId, agent, perCallCap, totalCap, validAfter, validBefore, payeeRestricted
        );
    }

    /// @notice Permanently revoke a session. There is no un-revoke and no regrant.
    function revokeSession(bytes32 sessionId) external onlyExecutor {
        Session storage session = _session(sessionId);
        if (session.revoked) revert SessionRevokedError(sessionId);
        session.revoked = true;
        emit SessionRevoked(sessionId);
    }

    function setPayeeAllowed(bytes32 sessionId, address payee, bool allowed) external onlyExecutor {
        Session storage session = _session(sessionId);
        if (!session.payeeRestricted) revert RecipientNotAllowed(sessionId, payee);
        if (payee == address(0)) revert ZeroAddress();
        allowedPayees[sessionId][payee] = allowed;
        emit PayeeAllowed(sessionId, payee, allowed);
    }

    function pause() external onlyExecutor {
        if (paused) revert PausedError();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyExecutor {
        if (!paused) revert PausedError();
        paused = false;
        emit Unpaused(msg.sender);
    }

    // ---------------------------------------------------------------------
    // Settlement
    // ---------------------------------------------------------------------

    /// @notice Settle a signed payment. Anyone may relay; only the session agent's
    ///         signature authorizes the spend.
    function spend(Payment calldata payment, bytes calldata signature) external nonReentrant {
        if (paused) revert PausedError();
        if (payment.paymentId == bytes32(0)) revert ZeroId();
        if (payment.payee == address(0) || payment.payee == executor) revert ZeroAddress();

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
        if (session.payeeRestricted && !allowedPayees[payment.sessionId][payment.payee]) {
            revert RecipientNotAllowed(payment.sessionId, payment.payee);
        }

        if (!_isValidSignature(session.agent, _paymentDigest(payment), signature)) revert BadSignature();

        usedPaymentIds[payment.sessionId][payment.paymentId] = true;
        session.spent += uint128(payment.amount);

        _transferExact(payment.payee, payment.amount);

        emit PaymentSettled(
            payment.sessionId, payment.paymentId, payment.payee, payment.agent, msg.sender, payment.amount
        );
    }

    /// @dev Moves `amount` from the Safe to `payee` and proves it moved exactly.
    ///      The Safe's token balance is the hard limit; caps are only a ceiling.
    ///      Exactness must hold on both sides: a fee-on-transfer or partial token
    ///      can debit the full amount while delivering less, so the payee side is
    ///      checked too. Any mismatch reverts the whole settlement.
    function _transferExact(address payee, uint256 amount) private {
        uint256 safeBefore = _balanceOf(executor);
        if (amount > safeBefore) revert InsufficientBalance(amount, safeBefore);
        uint256 payeeBefore = _balanceOf(payee);

        bool ok = IExecutorModule(executor).execTransactionFromModule(
            token, 0, abi.encodeCall(IERC20Module.transfer, (payee, amount)), 0
        );
        if (!ok) revert ModuleCallFailed();

        uint256 safeAfter = _balanceOf(executor);
        uint256 debited = safeBefore > safeAfter ? safeBefore - safeAfter : 0;
        if (safeBefore < safeAfter || debited != amount) revert NonExactTransfer(amount, debited);

        uint256 payeeAfter = _balanceOf(payee);
        uint256 credited = payeeAfter > payeeBefore ? payeeAfter - payeeBefore : 0;
        if (credited != amount) revert NonExactTransfer(amount, credited);
    }
    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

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

    function hashPayment(Payment calldata payment) external view returns (bytes32) {
        return _paymentDigest(payment);
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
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

    function _isValidSignature(address signer, bytes32 digest, bytes calldata signature)
        private
        view
        returns (bool)
    {
        if (signer.code.length != 0) {
            (bool ok, bytes memory result) = signer.staticcall(
                abi.encodeCall(IERC1271Module.isValidSignature, (digest, signature))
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

    function _balanceOf(address account) private view returns (uint256 balance) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeCall(IERC20Module.balanceOf, (account)));
        if (!ok || data.length < 32) revert TokenCallFailed();
        balance = abi.decode(data, (uint256));
    }
}