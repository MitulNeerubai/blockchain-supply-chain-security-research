// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/Strings.sol";
import "./TrustRegistry.sol";
import "./DIDRegistry.sol";
import "./AuditLog.sol";

/// @title CredentialRegistry - the licence chain
/// @notice Who may licence whom is fixed by role:
///           rootGA ──(TrustRegistry)──▶ LocalGovt
///           LocalGovt    ──ManufacturingLicense──▶ Manufacturer
///           Manufacturer ──TradeLicense──────────▶ Distributor
///           Distributor  ──TradeLicense──────────▶ Retailer
///         A holder can be licensed by SEVERAL issuers (e.g. a Distributor working
///         for two Manufacturers) but holds at most one live licence per issuer.
///         A credential is only valid while its issuer is still trusted
///         (cascading revocation): revoking an LG suspends its Manufacturers,
///         their Distributors and their Retailers. To retire an LG without that
///         disruption, rootGA first hands its licences to another licensed LG
///         (`transferLicences`) and only then revokes it.
contract CredentialRegistry {
    struct Credential {
        bytes32 id;
        address issuer;
        address holder;
        string  credType;
        uint256 issuedAt;
        uint256 expiresAt;
        bool    revoked;
        uint256 revokedAt;
    }

    /// Licence state between one issuer and one holder (also used for "any issuer").
    enum State { None, Active, Revoked, Expired, Suspended }

    string public constant MANUFACTURING_LICENSE = "ManufacturingLicense";
    string public constant TRADE_LICENSE         = "TradeLicense";

    TrustRegistry public immutable trustRegistry;
    DIDRegistry   public immutable didRegistry;
    AuditLog      public immutable auditLog;

    mapping(bytes32 => Credential) private _creds;
    mapping(address => bytes32[])  private _byIssuer;
    mapping(address => bytes32[])  private _byHolder;
    mapping(address => mapping(address => bytes32[])) private _byPair; // issuer => holder => ids
    bytes32[] private _all;
    uint256 private _nonce;

    // Licence applications: a holder asks a prospective issuer for a licence
    // (MF→LG, DT→MF, RT→DT). The issuer approves by issuing, which clears it.
    mapping(address => address[]) private _requests;                   // issuer => requesters
    mapping(address => mapping(address => uint256)) private _reqIndex; // issuer => requester => index+1 (0 = none)

    event CredentialIssued(bytes32 indexed credentialId, address indexed issuer, address indexed holder, string credType, uint256 expiresAt);
    event CredentialRevoked(bytes32 indexed credentialId, address indexed revokedBy, address indexed holder);
    event LicencesTransferred(address indexed fromIssuer, address indexed toIssuer, uint256 moved, uint256 remaining);
    event LicenceRequested(address indexed issuer, address indexed requester, string role);
    event LicenceRequestClosed(address indexed issuer, address indexed requester, string reason);

    constructor(address _trustRegistry, address _didRegistry, address _auditLog) {
        trustRegistry = TrustRegistry(_trustRegistry);
        didRegistry   = DIDRegistry(_didRegistry);
        auditLog      = AuditLog(_auditLog);
    }

    // ── Issue / revoke ──────────────────────────────────────────────────────
    /// @param holder     wallet to licence (its role decides the licence type)
    /// @param expiresAt  unix timestamp, must be in the future
    function issueCredential(address holder, uint256 expiresAt) external returns (bytes32 credentialId) {
        require(holder != msg.sender, "CredentialRegistry: cannot licence yourself");
        require(expiresAt > block.timestamp, "CredentialRegistry: expiry must be in the future");
        require(didRegistry.isActiveDID(msg.sender), "CredentialRegistry: issuer does not have an active DID");
        require(didRegistry.isActiveDID(holder), "CredentialRegistry: holder does not have an active DID");

        string memory credType = _licenceTypeFor(msg.sender, holder);
        require(activeCredentialFrom(msg.sender, holder) == bytes32(0),
            "CredentialRegistry: you already gave this company an active licence. Revoke it first.");

        credentialId = _issue(msg.sender, holder, credType, expiresAt);
        _clearRequest(msg.sender, holder, "approved");   // approving a licence clears any pending request
    }

    // ── Licence applications (request / approve / decline) ───────────────────
    /// @notice A holder applies to a prospective issuer for a licence.
    ///         Allowed pairings mirror the licence chain: MF→LG, DT→MF, RT→DT.
    function requestLicence(address issuer) external {
        require(issuer != msg.sender, "CredentialRegistry: cannot request a licence from yourself");
        require(didRegistry.isActiveDID(msg.sender), "CredentialRegistry: register a DID before applying");
        require(_canRequest(issuer, msg.sender), "CredentialRegistry: that company cannot license your role");
        require(activeCredentialFrom(issuer, msg.sender) == bytes32(0), "CredentialRegistry: they already issued you an active licence");
        require(_reqIndex[issuer][msg.sender] == 0, "CredentialRegistry: you already applied to this company");
        _requests[issuer].push(msg.sender);
        _reqIndex[issuer][msg.sender] = _requests[issuer].length;
        emit LicenceRequested(issuer, msg.sender, didRegistry.getRole(msg.sender));
    }

    /// @notice The applicant withdraws their own pending request.
    function cancelRequest(address issuer) external {
        require(_reqIndex[issuer][msg.sender] != 0, "CredentialRegistry: no pending request");
        _clearRequest(issuer, msg.sender, "withdrawn");
    }

    /// @notice The issuer declines a pending request without issuing a licence.
    function declineRequest(address requester) external {
        require(_reqIndex[msg.sender][requester] != 0, "CredentialRegistry: no pending request");
        _clearRequest(msg.sender, requester, "declined");
    }

    /// @notice Addresses currently applying to `issuer` for a licence.
    function getRequests(address issuer) external view returns (address[] memory) { return _requests[issuer]; }
    function getRequestCount(address issuer) external view returns (uint256) { return _requests[issuer].length; }
    function hasRequested(address issuer, address requester) external view returns (bool) { return _reqIndex[issuer][requester] != 0; }

    /// @notice rootGA hands the live Manufacturing Licences of one Local Government
    ///         to another LG that is currently licensed. Each licence is re-issued by
    ///         `to` with the SAME expiry date and the old one is closed in the same
    ///         transaction, so the Manufacturers (and everyone below them) never lose
    ///         their standing. Works whether `from` is still licensed or already revoked.
    /// @param limit  max licences to move in this call (block gas limit); call again
    ///               while `remaining` is not zero.
    function transferLicences(address from, address to, uint256 limit) external returns (uint256 moved, uint256 remaining) {
        require(msg.sender == trustRegistry.rootGA(), "CredentialRegistry: only rootGA can transfer licences");
        require(from != to, "CredentialRegistry: choose a different Local Government");
        require(keccak256(bytes(didRegistry.getRole(from))) == keccak256("LocalGovt"), "CredentialRegistry: source is not a Local Government");
        require(didRegistry.hasRole(to, "LocalGovt") && trustRegistry.isAuthorizedIssuer(to),
            "CredentialRegistry: the receiving Local Government is not licensed by rootGA");

        bytes32[] storage ids = _byIssuer[from];
        for (uint256 i = 0; i < ids.length; i++) {
            Credential storage c = _creds[ids[i]];
            if (c.revoked || block.timestamp > c.expiresAt) continue;
            if (moved == limit) { remaining++; continue; }
            c.revoked   = true;
            c.revokedAt = block.timestamp;
            emit CredentialRevoked(ids[i], msg.sender, c.holder);
            // The receiving LG may already licence this Manufacturer itself - then nothing to re-issue.
            if (activeCredentialFrom(to, c.holder) == bytes32(0)) _issue(to, c.holder, c.credType, c.expiresAt);
            moved++;
        }

        auditLog.logAction(msg.sender, "LICENCES_TRANSFERRED",
            string.concat("from=", Strings.toHexString(from), " to=", Strings.toHexString(to), " count=", Strings.toString(moved)));
        emit LicencesTransferred(from, to, moved, remaining);
    }

    function _issue(address issuer, address holder, string memory credType, uint256 expiresAt) internal returns (bytes32 credentialId) {
        // Supersede this issuer's stale (suspended/expired but not revoked) credentials for the holder.
        bytes32[] storage old = _byPair[issuer][holder];
        for (uint256 i = 0; i < old.length; i++) {
            Credential storage o = _creds[old[i]];
            if (!o.revoked) {
                o.revoked = true;
                o.revokedAt = block.timestamp;
                emit CredentialRevoked(old[i], issuer, holder);
            }
        }

        credentialId = keccak256(abi.encodePacked(issuer, holder, credType, _nonce++, block.timestamp));
        _creds[credentialId] = Credential({
            id: credentialId, issuer: issuer, holder: holder, credType: credType,
            issuedAt: block.timestamp, expiresAt: expiresAt, revoked: false, revokedAt: 0
        });
        _byIssuer[issuer].push(credentialId);
        _byHolder[holder].push(credentialId);
        _byPair[issuer][holder].push(credentialId);
        _all.push(credentialId);

        auditLog.logAction(issuer, "CREDENTIAL_ISSUED",
            string.concat("credId=", Strings.toHexString(uint256(credentialId), 32), " type=", credType, " holder=", Strings.toHexString(holder)));
        emit CredentialIssued(credentialId, issuer, holder, credType, expiresAt);
    }

    function extendCredential(bytes32 credentialId, uint256 newExpiresAt) external {
        Credential storage c = _creds[credentialId];
        require(c.issuer == msg.sender, "CredentialRegistry: only issuer can extend");
        require(!c.revoked, "CredentialRegistry: credential was revoked");
        require(newExpiresAt > c.expiresAt, "CredentialRegistry: new expiry must be after current expiry");
        c.expiresAt = newExpiresAt;
        auditLog.logAction(msg.sender, "CREDENTIAL_EXTENDED",
            string.concat("credId=", Strings.toHexString(uint256(credentialId), 32), " newExpiry=", Strings.toString(newExpiresAt)));
    }

    function revokeCredential(bytes32 credentialId) external {
        Credential storage c = _creds[credentialId];
        require(c.issuer != address(0), "CredentialRegistry: credential does not exist");
        require(c.issuer == msg.sender, "CredentialRegistry: only issuer can revoke");
        require(!c.revoked, "CredentialRegistry: already revoked");
        c.revoked = true;
        c.revokedAt = block.timestamp;
        auditLog.logAction(msg.sender, "CREDENTIAL_REVOKED", string.concat("credId=", Strings.toHexString(uint256(credentialId), 32)));
        emit CredentialRevoked(credentialId, msg.sender, c.holder);
    }

    // ── Validity (now) ──────────────────────────────────────────────────────
    /// @notice True if this credential is live: not revoked/expired, both DIDs
    ///         active, and the issuer is itself still trusted (recursively).
    function isCredentialActive(bytes32 credentialId) public view returns (bool) {
        Credential storage c = _creds[credentialId];
        if (c.issuer == address(0) || c.revoked) return false;
        if (block.timestamp > c.expiresAt) return false;
        if (!didRegistry.isActiveDID(c.holder) || !didRegistry.isActiveDID(c.issuer)) return false;
        return _issuerTrusted(c.issuer);
    }

    /// @notice Latest live credential of a holder from ANY issuer, or 0x0.
    function activeCredentialOf(address holder) public view returns (bytes32) {
        return _latestActive(_byHolder[holder]);
    }

    /// @notice Latest live credential `issuer` gave `holder`, or 0x0.
    function activeCredentialFrom(address issuer, address holder) public view returns (bytes32) {
        return _latestActive(_byPair[issuer][holder]);
    }

    /// @notice Holder has at least one live licence (from anyone).
    function isCredentialValid(address holder) public view returns (bool) {
        return activeCredentialOf(holder) != bytes32(0);
    }

    /// @notice Holder has a live licence from this specific issuer.
    ///         ProductTransfer only lets you ship to wallets YOU licensed.
    function isLicensedBy(address holder, address issuer) public view returns (bool) {
        return activeCredentialFrom(issuer, holder) != bytes32(0);
    }

    /// @notice State of the licence between issuer and holder (latest credential decides).
    function pairState(address issuer, address holder) external view returns (State) {
        return _stateOf(_byPair[issuer][holder]);
    }

    /// @notice Best state across all of a holder's credentials.
    function holderState(address holder) external view returns (State) {
        return _stateOf(_byHolder[holder]);
    }

    /// @notice Detailed check with a human-readable failure reason.
    function verifyCredential(bytes32 credentialId, address expectedHolder, string calldata expectedType)
        external view returns (bool valid, string memory reason)
    {
        Credential storage c = _creds[credentialId];
        if (c.issuer == address(0))                       return (false, "CHECK1_FAIL: credential does not exist");
        if (c.revoked)                                    return (false, "CHECK2_FAIL: credential has been revoked");
        if (block.timestamp > c.expiresAt)                return (false, "CHECK3_FAIL: credential has expired");
        if (!didRegistry.isActiveDID(c.issuer))           return (false, "CHECK4_FAIL: issuer DID has been deactivated");
        if (!didRegistry.isActiveDID(c.holder))           return (false, "CHECK5_FAIL: holder DID has been deactivated");
        if (!_issuerTrusted(c.issuer))                    return (false, "CHECK6_FAIL: issuer is no longer trusted (cascading revocation)");
        if (bytes(expectedType).length > 0 && keccak256(bytes(c.credType)) != keccak256(bytes(expectedType)))
                                                          return (false, "CHECK7_FAIL: credential type mismatch");
        if (expectedHolder != address(0) && c.holder != expectedHolder)
                                                          return (false, "CHECK8_FAIL: credential holder mismatch");
        return (true, "");
    }

    // ── Validity (at a past moment) - used by TraceabilityAudit ─────────────
    /// @notice Did `issuer` hold a non-revoked, non-expired licence for `holder` at time `t`?
    ///         (Direct check only; cascading trust is evaluated for "now" separately.)
    function wasLicensedAt(address issuer, address holder, uint256 t) external view returns (bool) {
        return _anyLiveAt(_byPair[issuer][holder], t);
    }

    /// @notice Did the holder hold any non-revoked, non-expired licence at time `t`?
    function hadLicenceAt(address holder, uint256 t) external view returns (bool) {
        return _anyLiveAt(_byHolder[holder], t);
    }

    // ── Views ───────────────────────────────────────────────────────────────
    function getCredential(bytes32 credentialId) external view returns (Credential memory) { return _creds[credentialId]; }
    function getCredentialsByHolder(address holder) external view returns (bytes32[] memory) { return _byHolder[holder]; }
    function getCredentialsByIssuer(address issuer) external view returns (bytes32[] memory) { return _byIssuer[issuer]; }
    function totalCredentials() external view returns (uint256) { return _all.length; }

    /// @notice Every credential ever issued plus whether each is live right now.
    ///         Lets the public explorer draw the whole trust hierarchy in one call.
    function getAllCredentials() external view returns (Credential[] memory list, bool[] memory active) {
        list = new Credential[](_all.length);
        active = new bool[](_all.length);
        for (uint256 i = 0; i < _all.length; i++) {
            list[i] = _creds[_all[i]];
            active[i] = isCredentialActive(_all[i]);
        }
    }

    /// @notice What licence `issuer` would give `holder`; reverts with the reason if not allowed.
    function licenceTypeFor(address issuer, address holder) external view returns (string memory) {
        return _licenceTypeFor(issuer, holder);
    }

    // ── Internal ────────────────────────────────────────────────────────────
    function _latestActive(bytes32[] storage ids) internal view returns (bytes32) {
        for (uint256 i = ids.length; i > 0; i--) {
            if (isCredentialActive(ids[i - 1])) return ids[i - 1];
        }
        return bytes32(0);
    }

    function _stateOf(bytes32[] storage ids) internal view returns (State) {
        if (ids.length == 0) return State.None;
        if (_latestActive(ids) != bytes32(0)) return State.Active;
        Credential storage c = _creds[ids[ids.length - 1]];
        if (c.revoked) return State.Revoked;
        if (block.timestamp > c.expiresAt) return State.Expired;
        return State.Suspended;
    }

    function _anyLiveAt(bytes32[] storage ids, uint256 t) internal view returns (bool) {
        for (uint256 i = 0; i < ids.length; i++) {
            Credential storage c = _creds[ids[i]];
            if (c.issuedAt <= t && t <= c.expiresAt && (c.revokedAt == 0 || c.revokedAt > t)) return true;
        }
        return false;
    }

    function _licenceTypeFor(address issuer, address holder) internal view returns (string memory) {
        if (didRegistry.hasRole(issuer, "LocalGovt")) {
            require(trustRegistry.isAuthorizedIssuer(issuer), "CredentialRegistry: Local Government is not licensed by rootGA");
            require(didRegistry.hasRole(holder, "Manufacturer"), "CredentialRegistry: Local Government can only licence Manufacturers");
            return MANUFACTURING_LICENSE;
        }
        if (didRegistry.hasRole(issuer, "Manufacturer")) {
            require(isCredentialValid(issuer), "CredentialRegistry: your Manufacturing License is not active");
            require(didRegistry.hasRole(holder, "Distributor"), "CredentialRegistry: Manufacturers can only licence Distributors");
            return TRADE_LICENSE;
        }
        if (didRegistry.hasRole(issuer, "Distributor")) {
            require(isCredentialValid(issuer), "CredentialRegistry: your Trade License is not active");
            require(didRegistry.hasRole(holder, "Retailer"), "CredentialRegistry: Distributors can only licence Retailers");
            return TRADE_LICENSE;
        }
        revert("CredentialRegistry: your role cannot issue licences");
    }

    /// LocalGovt is trusted while rootGA's licence stands; everyone else while
    /// they themselves hold a live credential. Depth is bounded by the 4 roles.
    function _issuerTrusted(address issuer) internal view returns (bool) {
        if (didRegistry.hasRole(issuer, "LocalGovt")) return trustRegistry.isAuthorizedIssuer(issuer);
        return isCredentialValid(issuer);
    }

    /// True if `issuer`'s role is allowed to license `requester`'s role.
    function _canRequest(address issuer, address requester) internal view returns (bool) {
        if (didRegistry.hasRole(issuer, "LocalGovt"))    return didRegistry.hasRole(requester, "Manufacturer");
        if (didRegistry.hasRole(issuer, "Manufacturer")) return didRegistry.hasRole(requester, "Distributor");
        if (didRegistry.hasRole(issuer, "Distributor"))  return didRegistry.hasRole(requester, "Retailer");
        return false;
    }

    /// Remove a pending request (swap-and-pop), if one exists.
    function _clearRequest(address issuer, address requester, string memory reason) internal {
        uint256 idx = _reqIndex[issuer][requester];
        if (idx == 0) return;
        address[] storage arr = _requests[issuer];
        uint256 last = arr.length;
        if (idx != last) { address moved = arr[last - 1]; arr[idx - 1] = moved; _reqIndex[issuer][moved] = idx; }
        arr.pop();
        _reqIndex[issuer][requester] = 0;
        emit LicenceRequestClosed(issuer, requester, reason);
    }
}
