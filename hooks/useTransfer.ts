'use client';

import { useState, useCallback } from 'react';
import type { Address, Hex, PublicClient } from 'viem';
import { useAccount, useConfig, usePublicClient, useWriteContract } from 'wagmi';
import { getCapabilities, sendCalls, waitForCallsStatus } from 'wagmi/actions';
import type { NFT } from '@/types/nft';
import {
  ERC721_ABI,
  ERC721_RECEIVED,
  ERC721_RECEIVER_ABI,
  MULTISEND_ABI,
  MULTISEND_ADDRESS,
  NORMIES_CONTRACT,
  hasCode,
  isDelegation,
} from '@/lib/contracts';

export type TransferStatus =
  | { phase: 'idle' }
  | { phase: 'signing'; current: number; total: number }
  | { phase: 'confirming'; txHash: string }
  | { phase: 'success'; txHash: string }
  | { phase: 'error'; error: string };

type RecipientMap = Map<string, string>; // tokenId -> recipient address
type Transfer = { to: Address; id: bigint };

const BATCH_TIMEOUT_MS = 10 * 60_000;

/** Walks an error's causes for an EIP-1193 / EIP-5792 code. */
function hasErrorCode(err: unknown, codes: number[]): boolean {
  let e = err as { code?: number; cause?: unknown } | undefined;
  for (let depth = 0; e && depth < 8; depth += 1) {
    if (typeof e.code === 'number' && codes.includes(e.code)) return true;
    e = e.cause as { code?: number; cause?: unknown } | undefined;
  }
  return false;
}

/** The wallet does not batch calls (as opposed to the person saying no). */
const batchUnsupported = (err: unknown) => hasErrorCode(err, [-32601, -32004, 4200, 5710, 5760]);
/** EIP-5792 "batch too large". */
const batchTooLarge = (err: unknown) => hasErrorCode(err, [5740]);

function parseError(err: unknown): string {
  if (!(err instanceof Error)) return 'Something went wrong';

  const msg = err.message;

  // User rejected in wallet
  if (msg.includes('User rejected') || msg.includes('user rejected') || msg.includes('User denied') || msg.includes('4001')) {
    return 'Transaction rejected in wallet';
  }

  // Insufficient funds
  if (msg.includes('insufficient funds') || msg.includes('INSUFFICIENT_FUNDS')) {
    return 'Insufficient ETH for gas fees';
  }

  if (msg.includes('InvalidERC721Recipient')) {
    return 'One of the recipients is a contract that cannot hold Normies';
  }

  // The multisend only serves plain wallets
  if (msg.includes('OnlyPlainWallet')) {
    return 'This wallet is a smart account, so it sends without the multisend. Try again.';
  }

  // The transfer validator refused the multisend
  if (msg.includes('CallerOrFromMustBeWhitelisted')) {
    return 'Multisend is not switched on for Normies yet';
  }

  if (msg.includes('transfer from incorrect owner') || msg.includes('caller is not token owner or approved')) {
    return 'Transfer refused. Check approval and that this wallet still owns every Normie.';
  }

  // Execution reverted
  if (msg.includes('execution reverted') || msg.includes('reverted')) {
    return 'Transaction would fail on-chain. Check approval and ownership.';
  }

  // Network errors
  if (msg.includes('network') || msg.includes('NETWORK_ERROR') || msg.includes('timeout')) {
    return 'Network error. Check your connection and try again.';
  }

  // Fallback: truncate long messages
  if (msg.length > 120) {
    return msg.slice(0, 120) + '...';
  }

  return msg;
}

/**
 * A contract recipient must answer onERC721Received, so Normies are not stranded in a contract that
 * cannot move them. The multisend uses plain transferFrom, which asks nothing, so it is asked here
 * in a simulation before anything is signed. EIP-7702 delegated wallets are wallets.
 */
async function checkReceivers(client: PublicClient, owner: Address, transfers: Transfer[]) {
  const first = new Map<Address, bigint>();
  for (const { to, id } of transfers) if (!first.has(to)) first.set(to, id);

  await Promise.all(
    [...first].map(async ([to, id]) => {
      const code = await client.getCode({ address: to });
      if (!hasCode(code) || isDelegation(code)) return;
      let answer: Hex | null = null;
      try {
        ({ result: answer } = await client.simulateContract({
          account: NORMIES_CONTRACT,
          address: to,
          abi: ERC721_RECEIVER_ABI,
          functionName: 'onERC721Received',
          args: [owner, owner, id, '0x'],
        }));
      } catch {
        // A revert is a no.
      }
      if (answer !== ERC721_RECEIVED) throw new Error('InvalidERC721Recipient');
    }),
  );
}

/**
 * Sends Normies in bulk. A plain wallet goes through the ERC721Multisend contract in one
 * transaction. A wallet with code (a smart account, or an EIP-7702 delegated wallet) is refused by
 * the multisend by design, so it sends one direct transferFrom per Normie: in one confirmation
 * where the wallet batches calls atomically, else one transaction each.
 */
export function useTransfer() {
  const config = useConfig();
  const client = usePublicClient();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const [status, setStatus] = useState<TransferStatus>({ phase: 'idle' });

  const send = useCallback(
    async (transfers: Transfer[]) => {
      if (!client || !address || transfers.length === 0) return;
      const total = transfers.length;
      let moved = 0;

      try {
        setStatus({ phase: 'signing', current: 1, total: 1 });
        await checkReceivers(client, address, transfers);
        let lastHash = '';

        if (!hasCode(await client.getCode({ address }))) {
          const oneRecipient = transfers.every((t) => t.to === transfers[0].to);
          const ids = transfers.map((t) => t.id);
          const hash = oneRecipient
            ? await writeContractAsync({
                address: MULTISEND_ADDRESS,
                abi: MULTISEND_ABI,
                functionName: 'sendToOne',
                args: [NORMIES_CONTRACT, transfers[0].to, ids],
              })
            : await writeContractAsync({
                address: MULTISEND_ADDRESS,
                abi: MULTISEND_ABI,
                functionName: 'sendToMany',
                args: [NORMIES_CONTRACT, transfers.map((t) => t.to), ids],
              });
          setStatus({ phase: 'confirming', txHash: hash });
          const receipt = await client.waitForTransactionReceipt({ hash });
          if (receipt.status !== 'success') throw new Error('The send reverted on-chain, so nothing moved.');
          lastHash = hash;
          moved = total;
        } else {
          const direct = (t: Transfer) =>
            ({
              abi: ERC721_ABI,
              functionName: 'transferFrom',
              args: [address, t.to, t.id],
            }) as const;

          let rest = transfers;
          let size = rest.length;
          let atomic = false;
          if (rest.length > 1) {
            try {
              const caps = await getCapabilities(config, { account: address, chainId: client.chain?.id });
              const atomicStatus = (caps as { atomic?: { status?: string } })?.atomic?.status;
              atomic = atomicStatus === 'supported' || atomicStatus === 'ready';
            } catch {
              atomic = false;
            }
          }

          // One confirmation for the lot. Too large: half of it. No batching after all: one by one.
          while (atomic && rest.length > 0) {
            const chunk = rest.slice(0, size);
            setStatus({ phase: 'signing', current: 1, total: 1 });
            let id: string;
            try {
              ({ id } = await sendCalls(config, {
                account: address,
                calls: chunk.map((t) => ({ to: NORMIES_CONTRACT, ...direct(t) })),
                forceAtomic: true,
              }));
            } catch (err) {
              if (batchTooLarge(err) && size > 1) size = Math.ceil(size / 2);
              else if (batchUnsupported(err)) atomic = false;
              else throw err;
              continue;
            }
            setStatus({ phase: 'confirming', txHash: lastHash });
            const result = await waitForCallsStatus(config, { id, timeout: BATCH_TIMEOUT_MS });
            if (result.status !== 'success') throw new Error('The batch reverted on-chain.');
            lastHash = result.receipts?.[0]?.transactionHash ?? lastHash;
            moved += chunk.length;
            rest = rest.slice(chunk.length);
          }

          if (rest.length > 0) {
            const hashes: Hex[] = [];
            let stopped: unknown = null;
            for (let i = 0; i < rest.length; i += 1) {
              setStatus({ phase: 'signing', current: i + 1, total: rest.length });
              try {
                hashes.push(await writeContractAsync({ address: NORMIES_CONTRACT, ...direct(rest[i]) }));
              } catch (err) {
                stopped = err;
                break;
              }
            }
            if (hashes.length === 0) throw stopped;
            lastHash = hashes[hashes.length - 1];
            setStatus({ phase: 'confirming', txHash: lastHash });
            const receipts = await Promise.allSettled(hashes.map((hash) => client.waitForTransactionReceipt({ hash })));
            moved += receipts.filter((r) => r.status === 'fulfilled' && r.value.status === 'success').length;
            if (stopped) throw stopped;
            if (moved < total) throw new Error("Some transfers did not confirm. Check your wallet's activity.");
          }
        }

        setStatus({ phase: 'success', txHash: lastHash });
      } catch (err: unknown) {
        const why = parseError(err);
        setStatus({ phase: 'error', error: moved > 0 ? `Sent ${moved} of ${total}. ${why}` : why });
      }
    },
    [client, config, address, writeContractAsync],
  );

  const sendAllToOne = useCallback(
    (selectedNFTs: NFT[], recipient: string) =>
      send(selectedNFTs.map((nft) => ({ to: recipient as Address, id: BigInt(nft.identifier) }))),
    [send],
  );

  const sendToMultiple = useCallback(
    (selectedNFTs: NFT[], recipientMap: RecipientMap) =>
      send(
        selectedNFTs.flatMap((nft) => {
          const to = recipientMap.get(nft.identifier);
          return to ? [{ to: to as Address, id: BigInt(nft.identifier) }] : [];
        }),
      ),
    [send],
  );

  const reset = useCallback(() => setStatus({ phase: 'idle' }), []);

  return { status, sendAllToOne, sendToMultiple, reset, ready: !!client && !!address };
}
