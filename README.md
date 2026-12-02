# Normies Multisend
A helper DApp to send multiple Normies NFTs to multiple recipients.

Normies is ERC721C, so only whitelisted operators may move a token for its owner. A plain wallet
approves the `ERC721Multisend` contract once (`MULTISEND_ADDRESS` in `lib/contracts.ts`, source in
`smart-contracts/src/ERC721Multisend.sol`) and sends through it in one transaction. A smart account
or an EIP-7702 delegated wallet is refused by that contract by design, so it sends direct transfers
itself: one confirmation where the wallet batches calls, else one per Normie.
