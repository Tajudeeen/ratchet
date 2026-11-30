// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @dev Minimal stand-in for a Safe in tests and local demos. Implements the
///      module-execution surface a Safe exposes, with the same authorization
///      rule (only enabled modules may execute). NOT a Safe; never deploy this
///      to a live network.
contract MockSafeExecutor {
    address public owner;
    mapping(address => bool) public isModuleEnabled;

    error NotOwner();
    error NotModule();
    error CallFailed();

    constructor(address owner_) {
        owner = owner_;
    }

    function enableModule(address module) external {
        if (msg.sender != owner) revert NotOwner();
        isModuleEnabled[module] = true;
    }

    function disableModule(address module) external {
        if (msg.sender != owner) revert NotOwner();
        isModuleEnabled[module] = false;
    }

    /// @dev Lets tests act as the Safe: call `target` with `data` from this address.
    function execute(address target, bytes calldata data) external returns (bytes memory) {
        if (msg.sender != owner) revert NotOwner();
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }

    /// @dev The Safe module API. `operation` is ignored here: tests use Call only.
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, uint8)
        external
        returns (bool success)
    {
        if (!isModuleEnabled[msg.sender]) revert NotModule();
        (success,) = to.call{value: value}(data);
        if (!success) revert CallFailed();
    }

    receive() external payable {}
}