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
import {
  fetchMaybeConfiguracionCnft,
} from "./src/generated/accounts/configuracionCnft";
import { getConfigurarCnftInstructionAsync } from "./src/generated/instructions/configurarCnft";
import { findConfiguracionCnftPda } from "./src/generated/pdas/configuracionCnft";

/**
 * Dashboard-facing cNFT recognition operations.
 *
 * The tree/collection pair lives in the on-chain ConfiguracionCnft PDA, scoped
 * to the owner that created it and the dealership. ReconocimientoColeccion keeps
 * its original collection and the milestone metadata URIs, so its layout is
 * unchanged; the cNFT collection is authoritative in the new PDA.
 */

export type CnftConfig = {
  owner: string;
  concesionario: string;
  collection: string;
  tree: string;
};

type CnftRpc = Parameters<typeof fetchMaybeConfiguracionCnft>[0];

function requireAddress(value: string, label: string) {
  try {
    return address(value.trim());
  } catch {
    throw new Error(`${label} no es una dirección válida de Solana.`);
  }
}

/** Reads the authoritative tree/collection pair from the owner-linked PDA. */
export async function readCnftConfigOnChain(
  rpc: CnftRpc,
  owner: string,
  concesionario: string
): Promise<CnftConfig | null> {
  if (!owner || !concesionario) return null;
  const [pda] = await findConfiguracionCnftPda({
    owner: requireAddress(owner, "La wallet del concesionario"),
    concesionario: requireAddress(concesionario, "El concesionario"),
  });
  const account = await fetchMaybeConfiguracionCnft(rpc, pda);
  if (!account.exists) return null;
  const data = account.data;
  if (data.owner !== owner || data.concesionario !== concesionario) {
    throw new Error("La configuración cNFT on-chain no corresponde al owner y concesionario seleccionados.");
  }
  return {
    owner: data.owner,
    concesionario: data.concesionario,
    collection: data.collection,
    tree: data.tree,
  };
}

/** Writes or updates the PDA; it can be called again to change the tree. */
export async function prepareCnftConfigInstruction({
  ownerSigner,
  concesionario,
  tree,
  collection,
}: {
  ownerSigner: TransactionSigner;
  concesionario: string;
  tree: string;
  collection: string;
}) {
  const concesionarioAddress = requireAddress(concesionario, "El concesionario");
  const treeAddress = requireAddress(tree, "El árbol configurado");
  const collectionAddress = requireAddress(collection, "La colección configurada");
  return getConfigurarCnftInstructionAsync({
    owner: ownerSigner,
    concesionario: concesionarioAddress,
    tree: treeAddress,
    collection: collectionAddress,
    treeAddress,
    collectionAddress,
  });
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
