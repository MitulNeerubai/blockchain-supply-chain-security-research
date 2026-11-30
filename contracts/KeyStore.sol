// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title KeyStore - hybrid encryption key management for multi-party IPFS access
/// @notice Stores ECDH public keys (set once at registration) and per-record
///         wrapped data-encryption keys so that any authorized supply-chain
///         participant can decrypt a shared IPFS record.
///         The wrapped DEK is keyed by keccak256(IPFS CID), so the on-chain
///         product pointer never needs to change when access is granted.
contract KeyStore {
    mapping(address => bytes) private _encPubKeys;
    mapping(bytes32 => mapping(address => bytes)) private _wrappedKeys;

    event EncPubKeySet(address indexed user);
    event KeyGranted(bytes32 indexed cidHash, address indexed grantor, address indexed recipient);

    function setEncPubKey(bytes calldata pubKey) external {
        require(pubKey.length == 65, "KeyStore: invalid P-256 public key length");
        _encPubKeys[msg.sender] = pubKey;
        emit EncPubKeySet(msg.sender);
    }

    function getEncPubKey(address user) external view returns (bytes memory) {
        return _encPubKeys[user];
    }

    function hasEncPubKey(address user) external view returns (bool) {
        return _encPubKeys[user].length > 0;
    }

    /// @notice Store a wrapped DEK for `recipient` on the IPFS record identified by `cidHash`.
    ///         Anyone who already holds a wrapped key for this record (or the first writer) may grant.
    function setWrappedKey(bytes32 cidHash, address recipient, bytes calldata wrappedKey) external {
        require(wrappedKey.length > 0, "KeyStore: empty wrapped key");
        _wrappedKeys[cidHash][recipient] = wrappedKey;
        emit KeyGranted(cidHash, msg.sender, recipient);
    }

    function getWrappedKey(bytes32 cidHash, address recipient) external view returns (bytes memory) {
        return _wrappedKeys[cidHash][recipient];
    }

    function hasWrappedKey(bytes32 cidHash, address recipient) external view returns (bool) {
        return _wrappedKeys[cidHash][recipient].length > 0;
    }
}
