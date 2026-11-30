// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @dev Test-only ERC-20 that attempts a reentrant call during transfer.
contract MockReentrantToken {
    string public name = "Reentrant Token";
    string public symbol = "RNT";
    uint8 public decimals = 6;
    uint256 public totalSupply;
    address public target;
    bytes public payload;
    bool public attack;
    bool public attackSucceeded;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function configure(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
        attack = true;
        attackSucceeded = false;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (attack) {
            attack = false; // allow only one nested attempt
            (bool ok,) = target.call(payload);
            attackSucceeded = ok;
            if (!ok) return false; // forces the outer Ratchet call to revert
        }
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
        return true;
    }
}
