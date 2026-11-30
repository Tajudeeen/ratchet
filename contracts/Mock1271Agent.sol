// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract Mock1271Agent {
    bytes4 private constant MAGIC = 0x1626ba7e;
    uint256 private constant N_DIV_2 = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    address public immutable signer;

    constructor(address signer_) { signer = signer_; }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        if (signature.length != 65) return 0xffffffff;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if ((v != 27 && v != 28) || uint256(s) > N_DIV_2) return 0xffffffff;
        return ecrecover(digest, v, r, s) == signer ? MAGIC : bytes4(0xffffffff);
    }
}
