// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "./CredentialRegistry.sol";
import "./DIDRegistry.sol";
import "./AuditLog.sol";

// ProductTransferV2 - Merkle-commitment supply chain tracking with ERC-721 NFTs.
// Each pallet is minted as an NFT; sub-items (cases/boxes/units) are tracked via
// Merkle proofs and custom ownership mappings.
// Leaf encoding: (uint8 level, bytes32 id, bytes32 parentId)
// Off-chain: OZ StandardMerkleTree (double-hashed leaves, sorted-pair hashing)
contract ProductTransferV2 is ERC721 {
    CredentialRegistry public immutable credRegistry;
    DIDRegistry        public immutable didRegistry;
    AuditLog           public immutable auditLog;

    uint8 public constant LEVEL_PALLET = 0;
    uint8 public constant LEVEL_CASE   = 1;
    uint8 public constant LEVEL_BOX    = 2;
    uint8 public constant LEVEL_UNIT   = 3;

    struct PalletInput {
        bytes32 palletId;
        bytes32 merkleRoot;
        uint32  numCases;
        uint32  numBoxes;
        uint32  numUnits;
        string  productName;
        string  batchNumber;
        string  ipfsCID;
    }

    struct TransferItem {
        bytes32 itemId;
        uint8   level;
        bytes32 parentId;
    }

    struct PalletCommitment {
        bytes32 palletId;
        bytes32 merkleRoot;
        uint32  numCases;
        uint32  numBoxes;
        uint32  numUnits;
        address manufacturer;
        uint256 committedAt;
        string  productName;
        string  batchNumber;
        string  ipfsCID;
    }

    mapping(bytes32 => PalletCommitment) private _pallets;
    bytes32[] private _allPalletIds;
    mapping(address => bytes32[]) private _mfPallets;

    /// itemId => current owner. address(0) means the item has never been
    /// individually transferred and is owned by whoever owns its parent /
    /// pallet. For the pallet itself, set to the MF at commit time.
    mapping(bytes32 => address) private _owners;

    /// manufacturer => keccak256(batchNumber) => true  (duplicate batch guard)
    mapping(address => mapping(bytes32 => bool)) private _batchUsed;

    /// itemId => palletId (set on first transfer, links item to its pallet)
    mapping(bytes32 => bytes32) private _itemPallet;

    /// itemId => parentId (cached parent chain for full ownership resolution)
    mapping(bytes32 => bytes32) private _parentOf;

    /// Duplicate-sale detection (professor: "flag any idU sold more than once")
    mapping(bytes32 => uint256) private _saleCount;
    mapping(bytes32 => address) private _firstSoldBy;
    mapping(bytes32 => uint256) private _firstSoldAt;

    /// Pending transfers: itemId => TransferRequest
    struct TransferRequest {
        address from;
        address to;
        bytes32 palletId;
        uint8   level;
        uint256 initiatedAt;
    }
    mapping(bytes32 => TransferRequest) private _pendingTransfers;
    bytes32[] private _pendingTransferIds;

    /// Pending returns: itemId => ReturnRequest
    struct ReturnRequest {
        address from;
        address to;
        bytes32 palletId;
        uint8   level;
        string  reason;
        uint256 requestedAt;
    }
    mapping(bytes32 => ReturnRequest) private _pendingReturns;
    bytes32[] private _pendingReturnIds;

    // Events (professor item 5: use events for audit-trail data)
    event PalletCommitted(
        bytes32 indexed palletId, address indexed manufacturer,
        bytes32 merkleRoot, uint32 numCases, uint32 numBoxes, uint32 numUnits,
        string productName, string batchNumber, string ipfsCID
    );
    event PalletsBatchCommitted(address indexed manufacturer, uint256 count);
    event ItemTransferred(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed from, address to, uint8 level
    );
    event ItemBatchTransferred(
        bytes32 indexed palletId, address indexed from, address indexed to,
        uint256 count
    );
    event ItemSold(
        bytes32 indexed itemId, bytes32 indexed palletId,
        address indexed retailer, bool duplicate
    );
    event ItemReturned(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed from, address to, uint8 level, string reason
    );
    event ReturnRequested(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed from, address to, string reason
    );
    event ReturnAccepted(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed acceptedBy
    );
    event ReturnCancelled(
        bytes32 indexed itemId, address indexed cancelledBy
    );
    event TransferInitiated(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed from, address to, uint8 level
    );
    event TransferAccepted(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed acceptedBy
    );
    event TransferCancelled(
        bytes32 indexed itemId, address indexed cancelledBy
    );
    event ItemRecalled(
        bytes32 indexed palletId, bytes32 indexed itemId,
        address indexed manufacturer, address from, uint8 level, string reason
    );

    constructor(address _credRegistry, address _didRegistry, address _auditLog)
        ERC721("Supply Chain Product", "SCP")
    {
        credRegistry = CredentialRegistry(_credRegistry);
        didRegistry  = DIDRegistry(_didRegistry);
        auditLog     = AuditLog(_auditLog);
    }

    // ── Commit ──────────────────────────────────────────────────────────────

    function commitPallet(
        bytes32 palletId,
        bytes32 merkleRoot,
        uint32  numCases,
        uint32  numBoxes,
        uint32  numUnits,
        string calldata productName,
        string calldata batchNumber,
        string calldata ipfsCID
    ) external {
        require(didRegistry.hasRole(msg.sender, "Manufacturer"), "V2: only Manufacturers");
        require(credRegistry.isCredentialValid(msg.sender), "V2: no valid credential");
        require(bytes(productName).length > 0, "V2: empty product name");
        require(_pallets[palletId].manufacturer == address(0), "V2: pallet already committed");
        require(merkleRoot != bytes32(0), "V2: empty root");
        require(numUnits > 0, "V2: no units");

        _storePallet(palletId, merkleRoot, numCases, numBoxes, numUnits, productName, batchNumber, ipfsCID);
        auditLog.logAction(msg.sender, "PALLET_COMMITTED", "");
    }

    function batchCommitPallets(PalletInput[] calldata pallets) external {
        uint256 n = pallets.length;
        require(n > 0, "V2: empty batch");
        require(didRegistry.hasRole(msg.sender, "Manufacturer"), "V2: only Manufacturers");
        require(credRegistry.isCredentialValid(msg.sender), "V2: no valid credential");

        for (uint256 i = 0; i < n; i++) {
            PalletInput calldata p = pallets[i];
            require(_pallets[p.palletId].manufacturer == address(0), "V2: pallet already committed");
            require(p.merkleRoot != bytes32(0), "V2: empty root");
            require(p.numUnits > 0, "V2: no units");
            _storePallet(p.palletId, p.merkleRoot, p.numCases, p.numBoxes, p.numUnits, p.productName, p.batchNumber, p.ipfsCID);
        }

        auditLog.logAction(msg.sender, "PALLETS_BATCH_COMMITTED", "");
        emit PalletsBatchCommitted(msg.sender, n);
    }

    function _storePallet(
        bytes32 palletId, bytes32 merkleRoot,
        uint32 numCases, uint32 numBoxes, uint32 numUnits,
        string calldata productName, string calldata batchNumber,
        string calldata ipfsCID
    ) private {
        bytes32 bk = keccak256(bytes(batchNumber));
        require(!_batchUsed[msg.sender][bk], "V2: batch number already used");
        _batchUsed[msg.sender][bk] = true;

        _pallets[palletId] = PalletCommitment({
            palletId:    palletId,
            merkleRoot:  merkleRoot,
            numCases:    numCases,
            numBoxes:    numBoxes,
            numUnits:    numUnits,
            manufacturer: msg.sender,
            committedAt: block.timestamp,
            productName: productName,
            batchNumber: batchNumber,
            ipfsCID:     ipfsCID
        });
        _allPalletIds.push(palletId);
        _mfPallets[msg.sender].push(palletId);
        _owners[palletId] = msg.sender;
        _mint(msg.sender, uint256(palletId));

        emit PalletCommitted(
            palletId, msg.sender, merkleRoot,
            numCases, numBoxes, numUnits, productName, batchNumber, ipfsCID
        );
    }

    /// @notice Register parent-chain mappings for items in a pallet so that
    ///         ownership resolution can walk the full hierarchy (unit -> box ->
    ///         case -> pallet). Call once after commitPallet.
    function registerItemParents(
        bytes32 palletId,
        bytes32[] calldata itemIds,
        bytes32[] calldata parentIds
    ) external {
        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer == msg.sender, "V2: only pallet manufacturer");
        require(itemIds.length == parentIds.length, "V2: length mismatch");
        for (uint256 i = 0; i < itemIds.length; i++) {
            if (_parentOf[itemIds[i]] == bytes32(0)) {
                _parentOf[itemIds[i]] = parentIds[i];
            }
        }
    }

    // ── Transfer (two-step: initiate -> accept) ─────────────────────────────

    /// @notice Initiate a transfer. Ownership stays with sender until recipient
    ///         accepts. Status becomes "In Transit".
    function initiateTransfer(
        bytes32 palletId,
        bytes32 itemId,
        uint8   level,
        bytes32 parentId,
        bytes32[] calldata proof,
        address to
    ) external {
        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer != address(0), "V2: pallet not found");
        require(to != address(0) && to != msg.sender, "V2: invalid recipient");
        require(_pendingTransfers[itemId].from == address(0), "V2: transfer already pending");

        _verifyProof(p.merkleRoot, level, itemId, parentId, proof);
        _checkOwnership(p, itemId, parentId, level);
        _checkTransferCredentials(p.manufacturer, to);

        _pendingTransfers[itemId] = TransferRequest({
            from: msg.sender, to: to, palletId: palletId,
            level: level, initiatedAt: block.timestamp
        });
        _pendingTransferIds.push(itemId);
        _itemPallet[itemId] = palletId;
        if (_parentOf[itemId] == bytes32(0)) _parentOf[itemId] = parentId;

        auditLog.logAction(msg.sender, "TRANSFER_INITIATED", "");
        emit TransferInitiated(palletId, itemId, msg.sender, to, level);
    }

    /// @notice Recipient accepts a pending transfer. Ownership moves.
    function acceptTransfer(bytes32 itemId) external {
        TransferRequest storage req = _pendingTransfers[itemId];
        require(req.from != address(0), "V2: no pending transfer");
        require(req.to == msg.sender, "V2: not the transfer recipient");

        _owners[itemId] = msg.sender;

        bytes32 palletId = req.palletId;
        address from = req.from;
        uint8 level = req.level;
        delete _pendingTransfers[itemId];
        _removePendingTransferId(itemId);

        if (itemId == palletId) {
            _update(msg.sender, uint256(itemId), address(0));
        }

        auditLog.logAction(msg.sender, "TRANSFER_ACCEPTED", "");
        emit TransferAccepted(palletId, itemId, msg.sender);
        emit ItemTransferred(palletId, itemId, from, msg.sender, level);
    }

    /// @notice Sender cancels a pending transfer before acceptance.
    function cancelTransfer(bytes32 itemId) external {
        TransferRequest storage req = _pendingTransfers[itemId];
        require(req.from != address(0), "V2: no pending transfer");
        require(req.from == msg.sender, "V2: not the transfer sender");

        delete _pendingTransfers[itemId];
        _removePendingTransferId(itemId);

        auditLog.logAction(msg.sender, "TRANSFER_CANCELLED", "");
        emit TransferCancelled(itemId, msg.sender);
    }

    /// @notice Batch initiate transfers for multiple cases to the same recipient.
    function batchInitiateTransfer(
        bytes32              palletId,
        TransferItem[] calldata items,
        bytes32[]      calldata proof,
        bool[]         calldata proofFlags,
        address              to
    ) external {
        uint256 n = items.length;
        require(n > 0, "V2: empty batch");

        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer != address(0), "V2: pallet not found");
        require(to != address(0) && to != msg.sender, "V2: invalid recipient");

        bytes32[] memory leaves = new bytes32[](n);
        for (uint256 i = 0; i < n; i++) {
            leaves[i] = _leafHash(items[i].level, items[i].itemId, items[i].parentId);
        }
        require(
            MerkleProof.multiProofVerifyCalldata(proof, proofFlags, p.merkleRoot, leaves),
            "V2: invalid multi-proof"
        );

        _checkTransferCredentials(p.manufacturer, to);

        for (uint256 i = 0; i < n; i++) {
            require(_pendingTransfers[items[i].itemId].from == address(0), "V2: transfer already pending");
            _checkOwnership(p, items[i].itemId, items[i].parentId, items[i].level);
            _pendingTransfers[items[i].itemId] = TransferRequest({
                from: msg.sender, to: to, palletId: palletId,
                level: items[i].level, initiatedAt: block.timestamp
            });
            _pendingTransferIds.push(items[i].itemId);
            _itemPallet[items[i].itemId] = palletId;
            if (_parentOf[items[i].itemId] == bytes32(0)) _parentOf[items[i].itemId] = items[i].parentId;
            emit TransferInitiated(palletId, items[i].itemId, msg.sender, to, items[i].level);
        }

        auditLog.logAction(msg.sender, "BATCH_TRANSFER_INITIATED", "");
        emit ItemBatchTransferred(palletId, msg.sender, to, n);
    }

    // ── Verify (view, zero gas) ─────────────────────────────────────────────

    /// @notice Verify an item belongs to a pallet, resolve its current owner,
    ///         and check for duplicate sales. This is a view call - no gas.
    ///         The QR carries only idU; the app fetches the proof from IPFS.
    function verifyItem(
        bytes32 palletId,
        bytes32 itemId,
        uint8   level,
        bytes32 parentId,
        bytes32[] calldata proof
    ) external view returns (
        bool    valid,
        address manufacturer,
        address currentOwner,
        string  memory productName,
        uint256 committedAt,
        bool    soldBefore,
        uint256 numSales
    ) {
        PalletCommitment storage p = _pallets[palletId];
        if (p.manufacturer == address(0)) return (false, address(0), address(0), "", 0, false, 0);

        bytes32 leaf = _leafHash(level, itemId, parentId);
        if (!MerkleProof.verifyCalldata(proof, p.merkleRoot, leaf))
            return (false, address(0), address(0), "", 0, false, 0);

        manufacturer = p.manufacturer;
        productName  = p.productName;
        committedAt  = p.committedAt;
        currentOwner = _resolveOwner(p, itemId, parentId);
        numSales     = _saleCount[itemId];
        soldBefore   = numSales > 0;
        valid        = true;
    }

    // ── Mark sold (duplicate detection) ─────────────────────────────────────

    /// @notice Retailer records a unit sale. If the same idU has been sold
    ///         before, it is flagged as duplicate (copied-label attack).
    ///         Professor: "HMAC stops ID prediction and the state check stops
    ///         copying. Together they cover cloning."
    function markSold(
        bytes32 palletId,
        bytes32 itemId,
        uint8   level,
        bytes32 parentId,
        bytes32[] calldata proof
    ) external {
        require(didRegistry.hasRole(msg.sender, "Retailer"), "V2: only Retailers");
        require(credRegistry.isCredentialValid(msg.sender), "V2: no valid credential");

        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer != address(0), "V2: pallet not found");

        _verifyProof(p.merkleRoot, level, itemId, parentId, proof);
        if (_parentOf[itemId] == bytes32(0)) _parentOf[itemId] = parentId;

        address owner = _resolveOwner(p, itemId, parentId);
        require(owner == msg.sender, "V2: not the item owner");

        _saleCount[itemId]++;
        bool duplicate = _saleCount[itemId] > 1;
        if (!duplicate) {
            _firstSoldBy[itemId] = msg.sender;
            _firstSoldAt[itemId] = block.timestamp;
        }

        auditLog.logAction(msg.sender, duplicate ? "DUPLICATE_SALE" : "ITEM_SOLD", "");
        emit ItemSold(itemId, palletId, msg.sender, duplicate);
    }

    // ── Return (two-step: request -> accept) ──────────────────────────────

    /// @notice DS/RT requests a return. Ownership stays with sender until
    ///         the recipient accepts. Sender can cancel before acceptance.
    function requestReturn(
        bytes32 palletId,
        bytes32 itemId,
        uint8   level,
        bytes32 parentId,
        bytes32[] calldata proof,
        address to,
        string calldata reason
    ) external {
        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer != address(0), "V2: pallet not found");
        require(to != address(0) && to != msg.sender, "V2: invalid recipient");
        require(bytes(reason).length > 0, "V2: reason required");
        require(_pendingReturns[itemId].from == address(0), "V2: return already pending");

        _verifyProof(p.merkleRoot, level, itemId, parentId, proof);
        if (_parentOf[itemId] == bytes32(0)) _parentOf[itemId] = parentId;

        address itemOwner = _owners[itemId];
        require(itemOwner == msg.sender, "V2: not the item owner");

        if (to == p.manufacturer) {
            require(credRegistry.isCredentialValid(to), "V2: manufacturer credential invalid");
        } else {
            require(
                credRegistry.isLicensedBy(to, p.manufacturer),
                "V2: recipient not in manufacturer supply chain"
            );
        }

        _pendingReturns[itemId] = ReturnRequest({
            from: msg.sender, to: to, palletId: palletId,
            level: level, reason: reason, requestedAt: block.timestamp
        });
        _pendingReturnIds.push(itemId);

        auditLog.logAction(msg.sender, "RETURN_REQUESTED", reason);
        emit ReturnRequested(palletId, itemId, msg.sender, to, reason);
    }

    /// @notice Recipient accepts a pending return. Ownership transfers.
    function acceptReturn(bytes32 itemId) external {
        ReturnRequest storage req = _pendingReturns[itemId];
        require(req.from != address(0), "V2: no pending return");
        require(req.to == msg.sender, "V2: not the return recipient");

        _owners[itemId] = msg.sender;

        address from = req.from;
        bytes32 palletId = req.palletId;
        uint8 level = req.level;
        string memory reason = req.reason;
        delete _pendingReturns[itemId];
        _removePendingId(itemId);

        if (itemId == palletId) {
            _update(msg.sender, uint256(itemId), address(0));
        }

        auditLog.logAction(msg.sender, "RETURN_ACCEPTED", reason);
        emit ReturnAccepted(palletId, itemId, msg.sender);
        emit ItemReturned(palletId, itemId, from, msg.sender, level, reason);
    }

    /// @notice Sender cancels a pending return before it is accepted.
    function cancelReturn(bytes32 itemId) external {
        ReturnRequest storage req = _pendingReturns[itemId];
        require(req.from != address(0), "V2: no pending return");
        require(req.from == msg.sender, "V2: not the return sender");

        delete _pendingReturns[itemId];
        _removePendingId(itemId);

        auditLog.logAction(msg.sender, "RETURN_CANCELLED", "");
        emit ReturnCancelled(itemId, msg.sender);
    }

    /// @notice View a pending return request.
    function getPendingReturn(bytes32 itemId) external view returns (
        address from, address to, bytes32 palletId, uint8 level,
        string memory reason, uint256 requestedAt
    ) {
        ReturnRequest storage req = _pendingReturns[itemId];
        return (req.from, req.to, req.palletId, req.level, req.reason, req.requestedAt);
    }

    function getPendingReturnIds() external view returns (bytes32[] memory) {
        return _pendingReturnIds;
    }

    // ── Recall (force-pull items back up the chain) ─────────────────────────

    /// @notice Pallet manufacturer or pallet owner recalls an item downstream.
    ///         The manufacturer can recall any item in the pallet.
    ///         The pallet owner (e.g. distributor) can recall cases/boxes/units
    ///         that were transferred to someone else (e.g. retailer).
    function recallItem(
        bytes32 palletId,
        bytes32 itemId,
        uint8   level,
        bytes32 parentId,
        bytes32[] calldata proof,
        string calldata reason
    ) external {
        PalletCommitment storage p = _pallets[palletId];
        require(p.manufacturer != address(0), "V2: pallet not found");

        address palletOwner = _owners[palletId];
        bool isManufacturer = p.manufacturer == msg.sender;
        bool isPalletOwner  = palletOwner != address(0) && palletOwner == msg.sender;
        require(isManufacturer || isPalletOwner, "V2: only manufacturer or pallet owner");
        require(bytes(reason).length > 0, "V2: reason required");

        _verifyProof(p.merkleRoot, level, itemId, parentId, proof);
        if (_parentOf[itemId] == bytes32(0)) _parentOf[itemId] = parentId;

        address currentOwner = _resolveOwner(p, itemId, parentId);
        require(currentOwner != msg.sender, "V2: already owned by caller");

        _owners[itemId] = msg.sender;
        if (itemId == palletId) {
            _update(msg.sender, uint256(itemId), address(0));
        }

        auditLog.logAction(msg.sender, "ITEM_RECALLED", reason);
        emit ItemRecalled(palletId, itemId, msg.sender, currentOwner, level, reason);
    }

    function _removePendingTransferId(bytes32 itemId) private {
        uint256 len = _pendingTransferIds.length;
        for (uint256 i = 0; i < len; i++) {
            if (_pendingTransferIds[i] == itemId) {
                _pendingTransferIds[i] = _pendingTransferIds[len - 1];
                _pendingTransferIds.pop();
                return;
            }
        }
    }

    function _removePendingId(bytes32 itemId) private {
        uint256 len = _pendingReturnIds.length;
        for (uint256 i = 0; i < len; i++) {
            if (_pendingReturnIds[i] == itemId) {
                _pendingReturnIds[i] = _pendingReturnIds[len - 1];
                _pendingReturnIds.pop();
                return;
            }
        }
    }

    // ── Views ───────────────────────────────────────────────────────────────

    function getPallet(bytes32 palletId) external view returns (PalletCommitment memory) {
        return _pallets[palletId];
    }

    function getAllPalletIds() external view returns (bytes32[] memory) {
        return _allPalletIds;
    }

    function getManufacturerPallets(address mf) external view returns (bytes32[] memory) {
        return _mfPallets[mf];
    }

    function getItemOwner(bytes32 itemId) external view returns (address) {
        return _owners[itemId];
    }

    function getItemPallet(bytes32 itemId) external view returns (bytes32) {
        return _itemPallet[itemId];
    }

    function getSaleInfo(bytes32 itemId) external view returns (
        uint256 count, address firstSeller, uint256 firstSaleTime
    ) {
        return (_saleCount[itemId], _firstSoldBy[itemId], _firstSoldAt[itemId]);
    }

    function getPendingTransfer(bytes32 itemId) external view returns (
        address from, address to, bytes32 palletId, uint8 level, uint256 initiatedAt
    ) {
        TransferRequest storage req = _pendingTransfers[itemId];
        return (req.from, req.to, req.palletId, req.level, req.initiatedAt);
    }

    function getPendingTransferIds() external view returns (bytes32[] memory) {
        return _pendingTransferIds;
    }

    /// @notice Get item status: 0=WithManufacturer, 1=InTransit, 2=Delivered, 3=Sold
    function getItemStatus(bytes32 palletId, bytes32 itemId, bytes32 parentId)
        external view returns (uint8 status, address holder, address pendingTo)
    {
        PalletCommitment storage p = _pallets[palletId];
        if (p.manufacturer == address(0)) return (0, address(0), address(0));

        if (_pendingTransfers[itemId].from != address(0)) {
            return (1, _pendingTransfers[itemId].from, _pendingTransfers[itemId].to);
        }

        address owner = _resolveOwner(p, itemId, parentId);
        if (_saleCount[itemId] > 0) return (3, owner, address(0));
        if (owner == p.manufacturer) return (0, owner, address(0));
        return (2, owner, address(0));
    }

    function totalPallets() external view returns (uint256) {
        return _allPalletIds.length;
    }

    /// @notice Resolve the effective owner of an item, walking up: item ->
    ///         parent -> pallet manufacturer.
    function resolveOwner(bytes32 palletId, bytes32 itemId, bytes32 parentId)
        external view returns (address)
    {
        PalletCommitment storage p = _pallets[palletId];
        if (p.manufacturer == address(0)) return address(0);
        return _resolveOwner(p, itemId, parentId);
    }

    // ── Internal ────────────────────────────────────────────────────────────

    /// StandardMerkleTree leaf hash:
    ///   keccak256(bytes.concat(keccak256(abi.encode(level, id, parentId))))
    function _leafHash(uint8 level, bytes32 itemId, bytes32 parentId)
        internal pure returns (bytes32)
    {
        return keccak256(bytes.concat(keccak256(abi.encode(level, itemId, parentId))));
    }

    function _verifyProof(
        bytes32 root, uint8 level, bytes32 itemId, bytes32 parentId,
        bytes32[] calldata proof
    ) internal pure {
        require(
            MerkleProof.verifyCalldata(proof, root, _leafHash(level, itemId, parentId)),
            "V2: invalid Merkle proof"
        );
    }

    /// Ownership check. Walks the full parent chain: item -> parent -> grandparent -> ... -> pallet.
    function _checkOwnership(
        PalletCommitment storage p, bytes32 itemId, bytes32 parentId, uint8 /* level */
    ) internal view {
        address resolved = _resolveOwner(p, itemId, parentId);
        require(resolved == msg.sender, "V2: not the item owner");
    }

    /// Credential check for transfers. MF must have a valid credential;
    /// non-MF must be licensed by the pallet's manufacturer. The recipient
    /// must be licensed by the sender.
    function _checkTransferCredentials(address palletManufacturer, address to)
        internal view
    {
        if (msg.sender == palletManufacturer) {
            require(credRegistry.isCredentialValid(msg.sender), "V2: manufacturer credential invalid");
        } else {
            require(
                credRegistry.isLicensedBy(msg.sender, palletManufacturer),
                "V2: not licensed by this manufacturer"
            );
        }
        require(credRegistry.isLicensedBy(to, msg.sender), "V2: recipient not licensed by you");
    }

    /// Block direct ERC-721 transfers - products move only through contract functions.
    function _update(address to, uint256 tokenId, address auth)
        internal override returns (address)
    {
        address from = _ownerOf(tokenId);
        if (from != address(0) && auth != address(0)) {
            revert("V2: use contract transfer functions");
        }
        return super._update(to, tokenId, auth);
    }

    /// Walk the full parent chain: item -> parent -> grandparent -> ... -> pallet -> manufacturer.
    function _resolveOwner(PalletCommitment storage p, bytes32 itemId, bytes32 parentId)
        internal view returns (address)
    {
        address o = _owners[itemId];
        if (o != address(0)) return o;

        bytes32 cur = parentId;
        for (uint8 depth = 0; depth < 4 && cur != bytes32(0); depth++) {
            o = _owners[cur];
            if (o != address(0)) return o;
            cur = _parentOf[cur];
        }

        o = _owners[p.palletId];
        if (o != address(0)) return o;
        return p.manufacturer;
    }
}
