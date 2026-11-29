import { address, type Instruction, type TransactionSigner } from "@solana/kit";
import {
  buildCnftCollectionInstructions,
  buildCnftRecognitionInstructions,
  buildPublicTreeInstructions,
  cnftAlreadyIssued,
  cnftIdFromTransaction,
  readCnftTreeInfo,
  readIssuedCnfts,
  verifyCnftCollection,
  type CnftTreeInfo,
  type IssuedCnft,
} from "./cnft";

/**
 * Dashboard-facing cNFT recognition operations.
 *
 * The tree/collection pair lives in localStorage per owner + dealership. The
 * collection address and the per-milestone metadata URIs remain in the existing
 * on-chain ReconocimientoColeccion account, so its layout is unchanged.
 */

export type CnftConfig = {
  collection: string;
  tree: string;
};

const storagePrefix = "moto-ledger:cnft:";

function storageKey(owner: string, dealership: string) {
  return `${storagePrefix}${owner}:${dealership}`;
}

export function readCnftConfig(owner: string, dealership: string): CnftConfig | null {
  if (typeof window === "undefined" || !owner || !dealership) return null;
  try {
    const raw = window.localStorage.getItem(storageKey(owner, dealership));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CnftConfig>;
    if (!parsed.collection || !parsed.tree) return null;
    return { collection: parsed.collection, tree: parsed.tree };
  } catch {
    return null;
  }
}

export function saveCnftConfig(owner: string, dealership: string, config: CnftConfig | null) {
  if (typeof window === "undefined" || !owner || !dealership) return;
  try {
    if (config) {
      window.localStorage.setItem(storageKey(owner, dealership), JSON.stringify(config));
    } else {
      window.localStorage.removeItem(storageKey(owner, dealership));
    }
  } catch {
    // Storage can be unavailable (private mode); the app stays usable.
  }
}

function requireAddress(value: string, label: string) {
  try {
    return address(value.trim());
  } catch {
    throw new Error(`${label} no es una dirección válida de Solana.`);
  }
}

export async function validateCnftTree(tree: string, owner: string): Promise<CnftTreeInfo> {
  requireAddress(tree, "El árbol");
  const info = await readCnftTreeInfo(tree.trim());
  if (!info.isPublic && info.creator !== owner) {
    throw new Error("El árbol no es público y tu wallet no es su creador.");
  }
  if (info.minted >= info.capacity) {
    throw new Error("El árbol está lleno.");
  }
  return info;
}

export async function prepareCnftCollection({
  owner,
  ownerSigner,
  dealershipName,
  metadataUri,
}: {
  owner: string;
  ownerSigner: TransactionSigner;
  dealershipName: string;
  metadataUri: string;
}) {
  requireAddress(owner, "La wallet del concesionario");
  return buildCnftCollectionInstructions({
    owner,
    ownerSigner,
    dealershipName,
    metadataUri,
  });
}

export async function preparePublicCnftTree({
  owner,
  ownerSigner,
}: {
  owner: string;
  ownerSigner: TransactionSigner;
}) {
  requireAddress(owner, "La wallet del concesionario");
  return buildPublicTreeInstructions({ owner, ownerSigner });
}

export function prepareCnftRecognition({
  owner,
  ownerSigner,
  config,
  destination,
  milestone,
  customerId,
  metadataUri,
}: {
  owner: string;
  ownerSigner: TransactionSigner;
  config: CnftConfig;
  destination: string;
  milestone: number;
  customerId: number;
  metadataUri: string;
}): Instruction[] {
  requireAddress(owner, "La wallet del concesionario");
  requireAddress(config.tree, "El árbol configurado");
  requireAddress(config.collection, "La colección configurada");
  requireAddress(destination, "La wallet destinataria del reconocimiento");
  return buildCnftRecognitionInstructions({
    owner,
    ownerSigner,
    tree: config.tree,
    collection: config.collection,
    destination,
    milestone,
    customerId,
    metadataUri,
  });
}

export {
  cnftAlreadyIssued,
  cnftIdFromTransaction,
  readIssuedCnfts,
  verifyCnftCollection,
  type CnftTreeInfo,
  type IssuedCnft,
};
