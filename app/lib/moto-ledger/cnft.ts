import {
  AccountRole,
  addSignersToInstruction,
  address,
  createKeyPairSignerFromBytes,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  createNoopSigner,
  generateSigner,
  publicKey,
  some,
  type Umi,
} from "@metaplex-foundation/umi";
import { base58 } from "@metaplex-foundation/umi/serializers";
import {
  createCollection,
  fetchCollection,
  mplCore,
} from "@metaplex-foundation/mpl-core";
import {
  createTreeV2,
  fetchTreeConfigFromSeeds,
  mintV2,
  parseLeafFromMintV2Transaction,
  mplBubblegum,
} from "@metaplex-foundation/mpl-bubblegum";
import {
  dasApi,
  type DasApiInterface,
} from "@metaplex-foundation/digital-asset-standard-api";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { normalizeRecognitionMetadataUri } from "./recognitions";

/**
 * Bubblegum V2 recognition layer.
 *
 * The shared on-chain program is untouched: this module only builds client-side
 * instructions for a public Merkle tree and a Metaplex Core collection with the
 * BubblegumV2 plugin. A cNFT has no account of its own, so issuing one adds a
 * leaf to the tree instead of creating an asset account.
 */

export type CnftTreeInfo = {
  capacity: number;
  minted: number;
  isPublic: boolean;
  creator: string;
};

export type IssuedCnft = {
  id: string;
  owner: string;
  milestone: number;
  customerId: number;
  metadataUri: string;
};

type UmiInstruction = {
  programId: string;
  keys: Array<{
    pubkey: string;
    isSigner: boolean;
    isWritable: boolean;
  }>;
  data: Uint8Array;
};

/** Endpoint with DAS support. Helius Devnet indexes the compressed leaves. */
export function cnftDasEndpoint() {
  const endpoint = process.env.NEXT_PUBLIC_DAS_RPC_URL?.trim();
  if (!endpoint) {
    throw new Error("Configura NEXT_PUBLIC_DAS_RPC_URL con un RPC con DAS (por ejemplo, Helius Devnet).");
  }
  return endpoint;
}

export function createCnftUmi() {
  return createUmi(cnftDasEndpoint())
    .use(mplCore())
    .use(mplBubblegum())
    .use(dasApi());
}

function das(umi: Umi) {
  return umi.rpc as unknown as DasApiInterface;
}

function toKitInstruction(instruction: UmiInstruction): Instruction {
  return {
    programAddress: address(instruction.programId),
    accounts: instruction.keys.map((account) => ({
      address: address(account.pubkey),
      role: account.isSigner
        ? account.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : account.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: instruction.data,
  };
}

/** Umi only assembles instructions; the connected wallet signs them with Kit. */
function toKitInstructions(
  builder: { getInstructions: () => UmiInstruction[] },
  signers: TransactionSigner[]
) {
  return builder
    .getInstructions()
    .map((instruction) => addSignersToInstruction(signers, toKitInstruction(instruction)));
}

function noopAuthority(owner: string) {
  return createNoopSigner(publicKey(address(owner)));
}

/**
 * A cNFT leaf only stores name, URI, creators and collection. The customer id
 * goes in the name (base36 keeps it within the 32-character limit) and the
 * dealership is implicit in the collection.
 */
export function cnftRecognitionName(milestone: number, customerId: number) {
  const longName = `Reconocimiento ${milestone} ${milestone === 1 ? "compra" : "compras"} #${customerId.toString(36)}`;
  return longName.length <= 32 ? longName : longName.replace(" #", " ");
}

export function parseCnftRecognitionName(name: string) {
  const match = name.match(/^Reconocimiento (\d+) compras? #?([0-9a-z]+)$/i);
  if (!match) return null;
  const customerId = Number.parseInt(match[2], 36);
  if (!Number.isSafeInteger(customerId)) return null;
  return { milestone: Number(match[1]), customerId };
}

export async function buildCnftCollectionInstructions({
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
  const umi = createCnftUmi();
  const collection = generateSigner(umi);
  const authority = noopAuthority(owner);
  const builder = createCollection(umi, {
    collection,
    name: `Reconocimientos ${dealershipName.trim()}`,
    uri: normalizeRecognitionMetadataUri(metadataUri),
    payer: authority,
    updateAuthority: authority.publicKey,
    plugins: [{ type: "BubblegumV2" }],
  });
  const collectionSigner = await createKeyPairSignerFromBytes(collection.secretKey);
  return {
    collection: collection.publicKey,
    instructions: toKitInstructions(builder, [ownerSigner, collectionSigner]),
  };
}

/** Creates a public tree. This is normally done once by the mentor. */
export async function buildPublicTreeInstructions({
  owner,
  ownerSigner,
  maxDepth = 14,
  maxBufferSize = 64,
}: {
  owner: string;
  ownerSigner: TransactionSigner;
  maxDepth?: number;
  maxBufferSize?: number;
}) {
  const umi = createCnftUmi();
  const merkleTree = generateSigner(umi);
  const authority = noopAuthority(owner);
  const builder = await createTreeV2(umi, {
    merkleTree,
    maxDepth,
    maxBufferSize,
    public: true,
    payer: authority,
    treeCreator: authority,
  });
  const treeSigner = await createKeyPairSignerFromBytes(merkleTree.secretKey);
  return {
    tree: merkleTree.publicKey,
    instructions: toKitInstructions(builder, [ownerSigner, treeSigner]),
  };
}

/** Validates that an existing collection is Core and has BubblegumV2 enabled. */
export async function verifyCnftCollection(collection: string) {
  const umi = createCnftUmi();
  const account = await fetchCollection(umi, publicKey(address(collection)));
  if (!account.bubblegumV2) {
    throw new Error("La colección no tiene el plugin BubblegumV2.");
  }
  return account;
}

export async function readCnftTreeInfo(tree: string): Promise<CnftTreeInfo> {
  const umi = createCnftUmi();
  const config = await fetchTreeConfigFromSeeds(umi, {
    merkleTree: publicKey(address(tree)),
  });
  return {
    capacity: Number(config.totalMintCapacity),
    minted: Number(config.numMinted),
    isPublic: config.isPublic,
    creator: config.treeCreator.toString(),
  };
}

/** Builds the mintV2 instruction; no extra keypair or account is created. */
export function buildCnftRecognitionInstructions({
  owner,
  ownerSigner,
  tree,
  collection,
  destination,
  milestone,
  customerId,
  metadataUri,
}: {
  owner: string;
  ownerSigner: TransactionSigner;
  tree: string;
  collection: string;
  destination: string;
  milestone: number;
  customerId: number;
  metadataUri: string;
}) {
  const umi = createCnftUmi();
  const authority = noopAuthority(owner);
  const collectionAddress = publicKey(address(collection));
  const builder = mintV2(umi, {
    payer: authority,
    treeCreatorOrDelegate: authority,
    collectionAuthority: authority,
    leafOwner: publicKey(address(destination)),
    merkleTree: publicKey(address(tree)),
    coreCollection: collectionAddress,
    metadata: {
      name: cnftRecognitionName(milestone, customerId),
      uri: normalizeRecognitionMetadataUri(metadataUri),
      sellerFeeBasisPoints: 0,
      collection: some(collectionAddress),
      creators: [],
    },
  });
  return toKitInstructions(builder, [ownerSigner]);
}

/** cNFTs are indexed asynchronously; retry briefly before giving up. */
export async function cnftIdFromTransaction(signature: string, attempts = 6) {
  const umi = createCnftUmi();
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const leaf = await parseLeafFromMintV2Transaction(
        umi,
        base58.serialize(signature)
      );
      return leaf.id.toString();
    } catch {
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
  return null;
}

/** Reads the issued leaves from the collection using the DAS API. */
export async function readIssuedCnfts(collection: string): Promise<IssuedCnft[]> {
  const umi = createCnftUmi();
  let result;
  try {
    result = await das(umi).getAssetsByGroup({
      groupKey: "collection",
      groupValue: collection,
      limit: 1000,
    });
  } catch (error) {
    throw new Error(
      "No se pudo consultar la DAS API. Revisa NEXT_PUBLIC_DAS_RPC_URL con tu endpoint de Helius Devnet. " +
        (error instanceof Error ? error.message : String(error))
    );
  }
  return result.items.flatMap((asset) => {
    const parsed = parseCnftRecognitionName(asset.content.metadata.name ?? "");
    if (!parsed) return [];
    return [{
      id: asset.id.toString(),
      owner: asset.ownership.owner.toString(),
      milestone: parsed.milestone,
      customerId: parsed.customerId,
      metadataUri: asset.content.json_uri,
    }];
  });
}

export async function cnftAlreadyIssued(
  collection: string,
  customerId: number,
  milestone: number
) {
  const issued = await readIssuedCnfts(collection);
  return issued.some(
    (item) => item.customerId === customerId && item.milestone === milestone
  );
}
