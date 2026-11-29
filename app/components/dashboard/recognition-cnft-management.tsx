"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  address,
  getBase58Decoder,
  getBase64Encoder,
  type Base58EncodedBytes,
} from "@solana/kit";
import { useConnectedWallet } from "@solana/kit-plugin-wallet/react";
import { toast } from "sonner";
import { useAppClient } from "../../lib/client-provider";
import { notifyTransactionSuccess } from "../../lib/transaction-toast";
import { useCluster } from "../cluster-context";
import { RecognitionCollectionMetadataUploader } from "./recognition-collection-metadata-uploader";
import { RecognitionMilestoneUploader } from "./recognition-milestone-uploader";
import {
  deriveReconocimientoColeccionPda,
  deriveWalletClientePda,
} from "../../lib/moto-ledger/pdas";
import { fetchReconocimientoColeccion } from "../../lib/moto-ledger/src/generated/accounts/reconocimientoColeccion";
import {
  getActualizarMetadataReconocimientosInstruction,
  getRegistrarColeccionReconocimientosInstruction,
} from "../../lib/moto-ledger/src/generated/instructions";
import {
  getVentaDecoder,
  getVentaDiscriminatorBytes,
} from "../../lib/moto-ledger/src/generated/accounts/venta";
import { REGISTRO_PROGRAM_ADDRESS } from "../../lib/moto-ledger/src/generated/programs";
import {
  RECOGNITION_MILESTONES,
  ipfsCidFromUri,
  normalizeRecognitionMetadataUri,
  type RecognitionConfig,
  type RecognitionMetadata,
  type RecognitionMilestone,
} from "../../lib/moto-ledger/recognitions";
import {
  cnftAlreadyIssued,
  cnftIdFromTransaction,
  prepareCnftCollection,
  prepareCnftConfigInstruction,
  prepareCnftRecognition,
  preparePublicCnftTree,
  readCnftConfigOnChain,
  readIssuedCnfts,
  validateCnftTree,
  verifyCnftCollection,
  type CnftConfig,
  type CnftTreeInfo,
  type IssuedCnft,
} from "../../lib/moto-ledger/reconocimientosCnft";

type CustomerProgress = {
  address: string;
  name: string;
  idCliente: number;
  purchases: number;
  wallet: string | null;
};

function shortAddress(value: string) {
  return `${value.slice(0, 5)}…${value.slice(-5)}`;
}

function recognitionKey(customer: CustomerProgress, milestone: number) {
  return `${customer.address}:${milestone}`;
}

function metadataFromUri(
  uri: string,
  milestone?: RecognitionMilestone,
  imageUri?: string
): RecognitionMetadata | undefined {
  if (!uri) return undefined;
  return {
    name: milestone ? `Reconocimiento ${milestone}` : "Colección de reconocimientos",
    symbol: milestone ? `ML-HITO-${milestone}` : "MOTO",
    description: milestone ? `Hito de compra ${milestone}` : "Colección de reconocimientos MotoLedger",
    imageUri: imageUri ?? "",
    metadataUri: uri,
  };
}

/** Recovers the milestone image from the JSON already stored in IPFS. */
async function resolveMilestoneImages(
  uris: Record<RecognitionMilestone, string>
) {
  const images: Partial<Record<RecognitionMilestone, string>> = {};
  await Promise.all(
    RECOGNITION_MILESTONES.map(async (milestone) => {
      const cid = ipfsCidFromUri(uris[milestone]);
      if (!cid) return;
      try {
        const response = await fetch(
          `/api/ipfs/metadata?cid=${encodeURIComponent(cid)}`
        );
        if (!response.ok) return;
        const metadata = (await response.json()) as { image?: unknown };
        if (typeof metadata.image === "string" && metadata.image) {
          images[milestone] = metadata.image;
        }
      } catch {
        // Gateway unavailable: the uploader keeps its default preview.
      }
    })
  );
  return images;
}

export function RecognitionCnftManagement({
  concesionario,
  nombreConcesionario,
}: {
  concesionario: string;
  nombreConcesionario: string;
}) {
  const client = useAppClient();
  const connected = useConnectedWallet(client);
  const owner = connected?.account.address ?? "";
  const signer = connected?.signer;
  const { cluster, getExplorerUrl } = useCluster();

  const [onChainConfig, setOnChainConfig] = useState<RecognitionConfig | null>(null);
  const [cnftConfig, setCnftConfig] = useState<CnftConfig | null>(null);
  const [collectionPda, setCollectionPda] = useState("");
  const [metadataUri, setMetadataUri] = useState("");
  const [treeInput, setTreeInput] = useState("");
  const [treeInfo, setTreeInfo] = useState<CnftTreeInfo | null>(null);
  const [existingCollection, setExistingCollection] = useState("");
  const [reconfiguring, setReconfiguring] = useState(false);
  const [customers, setCustomers] = useState<CustomerProgress[]>([]);
  const [issued, setIssued] = useState<IssuedCnft[]>([]);
  const [walletOverrides, setWalletOverrides] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  const loadOnChainConfig = useCallback(async () => {
    if (!concesionario || !owner) {
      setOnChainConfig(null);
      setCollectionPda("");
      return null;
    }
    const [pda] = await deriveReconocimientoColeccionPda(address(concesionario));
    setCollectionPda(pda);
    const info = await client.rpc.getAccountInfo(pda, { encoding: "base64" }).send();
    if (!info.value) {
      setOnChainConfig(null);
      setMetadataUri((current) => current);
      return null;
    }
    const account = await fetchReconocimientoColeccion(client.rpc, pda);
    if (account.data.concesionario !== concesionario || account.data.owner !== owner) {
      throw new Error("La configuración on-chain no corresponde al owner y concesionario seleccionados.");
    }
    const milestoneUris: Record<RecognitionMilestone, string> = {
      1: account.data.hito1MetadataUri,
      3: account.data.hito3MetadataUri,
      5: account.data.hito5MetadataUri,
    };
    const images = await resolveMilestoneImages(milestoneUris);
    const next: RecognitionConfig = {
      collection: account.data.collection,
      metadataUri: account.data.collectionMetadataUri,
      milestones: {
        1: metadataFromUri(milestoneUris[1], 1, images[1]),
        3: metadataFromUri(milestoneUris[3], 3, images[3]),
        5: metadataFromUri(milestoneUris[5], 5, images[5]),
      },
    };
    setOnChainConfig(next);
    setMetadataUri(account.data.collectionMetadataUri);
    return next;
  }, [client, concesionario, owner]);

  const loadData = useCallback(async () => {
    if (!owner || !concesionario) {
      setCustomers([]);
      setIssued([]);
      setCnftConfig(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const onChain = await loadOnChainConfig();
      const storedConfig = await readCnftConfigOnChain(client.rpc, owner, concesionario);
      if (storedConfig && onChain && storedConfig.collection !== onChain.collection) {
        throw new Error("La colección de la PDA cNFT no coincide con la colección registrada del concesionario.");
      }
      setCnftConfig(storedConfig);
      setTreeInput(storedConfig?.tree ?? "");
      setExistingCollection((current) => current || storedConfig?.collection || "");
      if (storedConfig) {
        try {
          setTreeInfo(await validateCnftTree(storedConfig.tree, owner));
        } catch (treeError) {
          console.warn("No se pudo validar el árbol on-chain:", treeError);
          setTreeInfo(null);
        }
      } else {
        setTreeInfo(null);
      }

      const saleDiscriminator = getBase58Decoder().decode(
        getVentaDiscriminatorBytes()
      ) as Base58EncodedBytes;
      const dealershipFilter = address(concesionario) as Base58EncodedBytes;
      const sales = await client.rpc.getProgramAccounts(
        REGISTRO_PROGRAM_ADDRESS,
        {
          encoding: "base64",
          filters: [
            { memcmp: { offset: 0n, bytes: saleDiscriminator, encoding: "base58" } },
            { memcmp: { offset: 8n, bytes: dealershipFilter, encoding: "base58" } },
          ],
        }
      ).send();

      const salesByCustomer = new Map<string, number>();
      for (const item of sales) {
        const sale = getVentaDecoder().decode(
          getBase64Encoder().encode(item.account.data[0])
        );
        salesByCustomer.set(sale.cliente, (salesByCustomer.get(sale.cliente) ?? 0) + 1);
      }

      const progress = await Promise.all(
        [...salesByCustomer.entries()].map(async ([customerAddress, purchases]) => {
          const customer = await client.registro.accounts.cliente.fetch(address(customerAddress));
          const [walletPda] = await deriveWalletClientePda(address(customerAddress));
          const walletInfo = await client.rpc.getAccountInfo(walletPda, { encoding: "base64" }).send();
          let wallet: string | null = null;
          if (walletInfo.value) {
            const linked = await client.registro.accounts.walletCliente.fetch(walletPda);
            wallet = linked.data.wallet;
          }
          return {
            address: customerAddress,
            name: customer.data.nombreCliente,
            idCliente: customer.data.idCliente,
            purchases,
            wallet,
          };
        })
      );
      progress.sort((a, b) => b.purchases - a.purchases || a.name.localeCompare(b.name));
      setCustomers(progress);

      if (storedConfig) {
        try {
          setIssued(await readIssuedCnfts(storedConfig.collection));
        } catch (dasError) {
          setIssued([]);
          setError(dasError instanceof Error ? dasError.message : "No se pudo consultar la DAS API.");
        }
      } else {
        setIssued([]);
      }
    } catch (loadError) {
      console.error("No se pudieron cargar los reconocimientos cNFT:", loadError);
      setError(loadError instanceof Error ? loadError.message : "No se pudieron consultar los reconocimientos cNFT.");
    } finally {
      setLoading(false);
    }
  }, [client, concesionario, loadOnChainConfig, owner]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  const persistMetadata = useCallback(async (next: RecognitionConfig) => {
    if (!signer || !owner || !collectionPda) {
      throw new Error("Conecta la wallet owner para actualizar la metadata on-chain.");
    }
    const ix = getActualizarMetadataReconocimientosInstruction({
      owner: signer,
      concesionario: address(concesionario),
      reconocimientoColeccion: address(collectionPda),
      collectionMetadataUri: normalizeRecognitionMetadataUri(
        next.collectionMetadata?.metadataUri ?? next.metadataUri
      ),
      hito1MetadataUri: next.milestones?.[1]?.metadataUri ?? "",
      hito3MetadataUri: next.milestones?.[3]?.metadataUri ?? "",
      hito5MetadataUri: next.milestones?.[5]?.metadataUri ?? "",
    });
    const tx = await client.sendTransaction([ix]);
    const refreshed = await fetchReconocimientoColeccion(client.rpc, address(collectionPda));
    const data = refreshed.data;
    const imageUriFor = (milestone: RecognitionMilestone) =>
      next.milestones?.[milestone]?.imageUri ||
      onChainConfig?.milestones?.[milestone]?.imageUri ||
      "";
    setOnChainConfig({
      collection: data.collection,
      metadataUri: data.collectionMetadataUri,
      milestones: {
        1: metadataFromUri(data.hito1MetadataUri, 1, imageUriFor(1)),
        3: metadataFromUri(data.hito3MetadataUri, 3, imageUriFor(3)),
        5: metadataFromUri(data.hito5MetadataUri, 5, imageUriFor(5)),
      },
    });
    setMetadataUri(data.collectionMetadataUri);
    notifyTransactionSuccess("Metadata de reconocimientos actualizada en Solana.", tx.context.signature);
  }, [client, collectionPda, concesionario, signer, owner, onChainConfig]);

  const run = useCallback(async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError("");
    setResult("");
    try {
      await action();
    } catch (actionError) {
      console.error(actionError);
      setError(actionError instanceof Error ? actionError.message : "No se pudo completar la operación.");
    } finally {
      setBusy(null);
    }
  }, []);

  const registerOnChain = useCallback(async (collection: string, uri: string) => {
    if (!signer) throw new Error("Conecta la wallet owner del concesionario.");
    const [pda] = await deriveReconocimientoColeccionPda(address(concesionario));
    const info = await client.rpc.getAccountInfo(pda, { encoding: "base64" }).send();
    if (info.value) return false;
    const ix = getRegistrarColeccionReconocimientosInstruction({
      owner: signer,
      concesionario: address(concesionario),
      collection: address(collection),
      reconocimientoColeccion: pda,
      collectionMetadataUri: uri,
    });
    const tx = await client.sendTransaction([ix]);
    notifyTransactionSuccess("Colección cNFT registrada on-chain.", tx.context.signature);
    return true;
  }, [client, concesionario, signer]);

  const checkTree = useCallback(() => run("tree", async () => {
    if (!owner) throw new Error("Conecta la wallet propietaria del concesionario.");
    const info = await validateCnftTree(treeInput, owner);
    setTreeInfo(info);
    setResult(`Árbol válido: ${info.isPublic ? "público" : "propio"}, ${info.minted.toLocaleString("es-MX")} de ${info.capacity.toLocaleString("es-MX")} hojas usadas.`);
  }), [owner, run, treeInput]);

  const createTree = useCallback(() => run("create-tree", async () => {
    if (!signer || !owner) throw new Error("Conecta la wallet propietaria del concesionario.");
    const before = await client.rpc.getBalance(address(owner)).send();
    const built = await preparePublicCnftTree({ owner, ownerSigner: signer });
    const tx = await client.sendTransaction(built.instructions);
    const after = await client.rpc.getBalance(address(owner)).send();
    const cost = Number(before.value - after.value) / 1_000_000_000;
    setTreeInput(built.tree);
    setTreeInfo(await validateCnftTree(built.tree, owner));
    setResult(`Árbol público creado: ${built.tree}. Costo: ${cost.toFixed(4)} SOL. Comparte esta dirección.`);
    notifyTransactionSuccess("Árbol público de Bubblegum V2 creado.", tx.context.signature);
  }), [client, signer, owner, run]);

  const createCollection = useCallback(() => run("collection", async () => {
    if (!signer || !owner) throw new Error("Conecta la wallet propietaria del concesionario.");
    const uri = normalizeRecognitionMetadataUri(metadataUri);
    await validateCnftTree(treeInput, owner);
    const built = await prepareCnftCollection({
      owner,
      ownerSigner: signer,
      dealershipName: nombreConcesionario,
      metadataUri: uri,
    });
    const tx = await client.sendTransaction(built.instructions);
    const registered = await registerOnChain(built.collection, uri);
    const configIx = await prepareCnftConfigInstruction({
      ownerSigner: signer,
      concesionario,
      tree: treeInput.trim(),
      collection: built.collection,
    });
    const configTx = await client.sendTransaction([configIx]);
    const config = {
      owner,
      concesionario,
      collection: built.collection,
      tree: treeInput.trim(),
    };
    setCnftConfig(config);
    setReconfiguring(false);
    setResult(`Colección Bubblegum V2 creada${registered ? " y registrada on-chain" : ". La PDA ya tenía otra colección"}. Árbol y colección guardados en la PDA cNFT.`);
    notifyTransactionSuccess("Colección cNFT creada y configurada on-chain.", tx.context.signature);
    notifyTransactionSuccess("Configuración cNFT guardada en Solana.", configTx.context.signature);
    await loadData();
  }), [client, signer, concesionario, loadData, metadataUri, nombreConcesionario, owner, registerOnChain, run, treeInput]);

  const reuseCollection = useCallback(() => run("reuse", async () => {
    if (!signer || !owner) throw new Error("Conecta la wallet propietaria del concesionario.");
    const collection = address(existingCollection.trim());
    await validateCnftTree(treeInput, owner);
    await verifyCnftCollection(collection);
    const uri = normalizeRecognitionMetadataUri(metadataUri);
    await registerOnChain(collection, uri);
    const configIx = await prepareCnftConfigInstruction({
      ownerSigner: signer,
      concesionario,
      tree: treeInput.trim(),
      collection: collection.toString(),
    });
    const configTx = await client.sendTransaction([configIx]);
    const config = {
      owner,
      concesionario,
      collection: collection.toString(),
      tree: treeInput.trim(),
    };
    setCnftConfig(config);
    setReconfiguring(false);
    setResult("Colección Bubblegum V2 existente y árbol guardados on-chain para este concesionario.");
    notifyTransactionSuccess("Configuración cNFT guardada en Solana.", configTx.context.signature);
    await loadData();
  }), [client, signer, concesionario, existingCollection, loadData, metadataUri, owner, registerOnChain, run, treeInput]);

  const pending = useMemo(() => {
    const issuedKeys = new Set(issued.map((item) => `${item.customerId}:${item.milestone}`));
    return customers.flatMap((customer) =>
      RECOGNITION_MILESTONES
        .filter((milestone) => customer.purchases >= milestone && !issuedKeys.has(`${customer.idCliente}:${milestone}`))
        .map((milestone) => ({ customer, milestone }))
    );
  }, [customers, issued]);

  const walletFor = useCallback(
    (customer: CustomerProgress, milestone: number) =>
      walletOverrides[recognitionKey(customer, milestone)]?.trim() || customer.wallet || "",
    [walletOverrides]
  );
  const readyPending = pending.filter(({ customer, milestone }) =>
    Boolean(walletFor(customer, milestone) && onChainConfig?.milestones?.[milestone as RecognitionMilestone]?.metadataUri)
  );

  const sendRecognition = useCallback(async (
    customer: CustomerProgress,
    milestone: RecognitionMilestone
  ) => {
    if (!signer || !owner || !cnftConfig) {
      throw new Error("Configura el árbol y la colección cNFT antes de emitir.");
    }
    const destination = walletFor(customer, milestone);
    if (!destination) throw new Error("Este cliente no tiene una wallet destinataria.");
    const uri = onChainConfig?.milestones?.[milestone]?.metadataUri;
    if (!uri) throw new Error("Primero configura la metadata on-chain de este hito.");
    if (await cnftAlreadyIssued(cnftConfig.collection, customer.idCliente, milestone)) {
      return { already: true as const, signature: "", cost: 0, id: null as string | null };
    }
    const instructions = prepareCnftRecognition({
      owner,
      ownerSigner: signer,
      config: cnftConfig,
      destination,
      milestone,
      customerId: customer.idCliente,
      metadataUri: uri,
    });
    const before = await client.rpc.getBalance(address(owner)).send();
    const tx = await client.sendTransaction(instructions);
    const after = await client.rpc.getBalance(address(owner)).send();
    const cost = Number(before.value - after.value) / 1_000_000_000;
    const id = await cnftIdFromTransaction(tx.context.signature, 3);
    return { already: false as const, signature: tx.context.signature, cost, id };
  }, [client, cnftConfig, signer, onChainConfig, owner, walletFor]);

  const issue = useCallback(async (customer: CustomerProgress, milestone: RecognitionMilestone) =>
    run(recognitionKey(customer, milestone), async () => {
      const sent = await sendRecognition(customer, milestone);
      if (sent.already) {
        setResult(`El cliente ${customer.name} ya tiene el reconocimiento del hito ${milestone}.`);
      } else {
        setResult(`Reconocimiento cNFT de ${milestone} ${milestone === 1 ? "compra" : "compras"} emitido para ${customer.name}. Costo: ${sent.cost.toFixed(6)} SOL.${sent.id ? ` Id: ${shortAddress(sent.id)}` : " Aparecerá en Emitidos cuando el indexador lo procese."}`);
        notifyTransactionSuccess(`cNFT del hito ${milestone} emitido.`, sent.signature);
      }
      await loadData();
    }), [loadData, run, sendRecognition]);

  const issueAll = useCallback(async () => run("batch", async () => {
    if (readyPending.length === 0) {
      toast.info("No hay reconocimientos listos para emitir. Revisa las wallets y la metadata de los hitos.");
      return;
    }
    let emitted = 0;
    let duplicates = 0;
    for (const { customer, milestone } of readyPending) {
      const sent = await sendRecognition(customer, milestone);
      if (sent.already) duplicates += 1;
      else emitted += 1;
    }
    await loadData();
    setResult(`Lote finalizado: ${emitted} cNFT emitido(s), ${duplicates} ya existente(s).`);
  }), [loadData, readyPending, run, sendRecognition]);

  const onMilestonesSaved = useCallback(async (next: RecognitionConfig) => {
    await run("metadata", async () => {
      await persistMetadata(next);
      setResult("Las URI de los hitos quedaron guardadas en la PDA on-chain.");
    });
  }, [persistMetadata, run]);

  const beginReconfiguration = useCallback(() => {
    if (!cnftConfig) return;
    setTreeInput(cnftConfig.tree);
    setExistingCollection(cnftConfig.collection);
    setReconfiguring(true);
    setResult("Puedes guardar otro árbol o colección; la PDA se actualizará on-chain.");
  }, [cnftConfig]);

  const cancelReconfiguration = useCallback(() => {
    setReconfiguring(false);
    setTreeInput(cnftConfig?.tree ?? "");
    setExistingCollection(cnftConfig?.collection ?? "");
  }, [cnftConfig]);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#e9ebee] bg-white p-6 shadow-[0_2px_8px_rgba(24,32,40,0.025)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[9px] font-bold tracking-[0.16em] text-[#e60012]">BUBBLEGUM V2 · cNFT</p>
            <h2 className="mt-2 text-[15px] font-bold text-[#252a30]">Reconocimientos comprimidos</h2>
            <p className="mt-1 text-[10px] text-[#858d96]">Cada certificado es una hoja del árbol de Merkle: sin renta por asset y con lectura mediante DAS.</p>
          </div>
          <button type="button" onClick={() => void loadData()} disabled={loading || busy !== null} className="rounded-lg border border-[#e2e5e8] px-3 py-2 text-[10px] font-semibold text-[#555e68] hover:bg-[#f7f8fa] disabled:opacity-50">
            {loading ? "Actualizando…" : "Actualizar"}
          </button>
        </div>

        {!owner ? (
          <p className="mt-5 rounded-lg bg-[#f7f8fa] p-4 text-[10px] text-[#858d96]">Conecta la wallet propietaria del concesionario para administrar sus cNFT.</p>
        ) : (
          <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="rounded-lg border border-[#edf0f2] p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold text-[#555e68]">Árbol y colección</p>
                {cnftConfig && !reconfiguring && <button type="button" onClick={beginReconfiguration} disabled={busy !== null} className="text-[9px] font-semibold text-[#68717b] hover:text-[#e60012] disabled:opacity-50">Cambiar árbol/colección</button>}
                {reconfiguring && <button type="button" onClick={cancelReconfiguration} disabled={busy !== null} className="text-[9px] font-semibold text-[#68717b] hover:text-[#e60012] disabled:opacity-50">Cancelar</button>}
              </div>

              {!process.env.NEXT_PUBLIC_DAS_RPC_URL && (
                <p className="mt-2 rounded-md bg-[#fff9ef] px-3 py-2 text-[9px] text-[#9a6a20]">Falta NEXT_PUBLIC_DAS_RPC_URL. Sin un RPC con DAS no se pueden listar ni evitar duplicados.</p>
              )}

              <label className="mt-3 block">
                <span className="mb-1 block text-[9px] font-semibold text-[#68717b]">Dirección del árbol público</span>
                <input value={treeInput} onChange={(event) => { setTreeInput(event.target.value); setTreeInfo(null); }} placeholder="Dirección del árbol compartido" spellCheck={false} disabled={busy !== null || (Boolean(cnftConfig) && !reconfiguring)} className="w-full rounded-lg border border-[#e2e5e8] px-3 py-2 font-mono text-[9px] outline-none focus:border-[#e60012]" />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={() => void checkTree()} disabled={busy !== null || !treeInput.trim()} className="rounded-lg border border-[#e2e5e8] px-3 py-2 text-[9px] font-semibold text-[#555e68] hover:border-[#e60012] disabled:opacity-50">Validar árbol</button>
                {treeInfo && <span className="self-center text-[9px] text-[#16845a]">{treeInfo.isPublic ? "Público" : "Propio"} · {treeInfo.minted}/{treeInfo.capacity} hojas</span>}
              </div>

              {cnftConfig && !reconfiguring ? (
                <div className="mt-4 space-y-2 rounded-lg bg-[#f8f9fa] p-3">
                  <p className="text-[9px] font-semibold text-[#555e68]">Colección cNFT</p>
                  <a href={getExplorerUrl(`address/${cnftConfig.collection}`)} target="_blank" rel="noopener noreferrer" className="block break-all font-mono text-[9px] text-[#e60012] underline decoration-dotted underline-offset-2">{cnftConfig.collection} ↗</a>
                  <p className="text-[9px] font-semibold text-[#555e68]">Árbol</p>
                  <a href={getExplorerUrl(`address/${cnftConfig.tree}`)} target="_blank" rel="noopener noreferrer" className="block break-all font-mono text-[9px] text-[#e60012] underline decoration-dotted underline-offset-2">{cnftConfig.tree} ↗</a>
                </div>
              ) : (
                <>
                  {!onChainConfig ? (
                    <RecognitionCollectionMetadataUploader client={client} owner={owner} dealership={concesionario} dealershipName={nombreConcesionario} cluster={cluster} onUploaded={setMetadataUri} />
                  ) : (
                    <p className="mt-3 text-[9px] text-[#9299a1]">La metadata de la colección ya está registrada on-chain.</p>
                  )}
                  <label className="mt-3 block">
                    <span className="mb-1 block text-[9px] font-semibold text-[#68717b]">URL HTTPS del JSON de metadata</span>
                    <input value={metadataUri} onChange={(event) => setMetadataUri(event.target.value)} placeholder="https://gateway…/metadata.json" spellCheck={false} className="w-full rounded-lg border border-[#e2e5e8] px-3 py-2 text-[10px] outline-none focus:border-[#e60012]" />
                  </label>
                  <button type="button" onClick={() => void createCollection()} disabled={busy !== null || !metadataUri.trim() || !treeInput.trim()} className="mt-3 rounded-lg bg-[#e60012] px-4 py-2.5 text-[10px] font-bold text-white hover:bg-[#c90010] disabled:opacity-50">
                    {busy === "collection" ? "Creando colección…" : "Crear colección Bubblegum V2"}
                  </button>
                  <details className="mt-3 border-t border-[#eff0f2] pt-3">
                    <summary className="cursor-pointer text-[9px] font-semibold text-[#68717b]">Usar una colección que ya creaste</summary>
                    <input value={existingCollection} onChange={(event) => setExistingCollection(event.target.value)} placeholder="Dirección de la colección Core con BubblegumV2" spellCheck={false} className="mt-2 w-full rounded-lg border border-[#e2e5e8] px-3 py-2 font-mono text-[9px] outline-none focus:border-[#e60012]" />
                    <button type="button" onClick={() => void reuseCollection()} disabled={busy !== null || !existingCollection.trim() || !treeInput.trim() || !metadataUri.trim()} className="mt-2 rounded-lg border border-[#e2e5e8] px-3 py-2 text-[9px] font-semibold text-[#555e68] hover:border-[#e60012] disabled:opacity-50">Usar esta colección</button>
                  </details>
                  <details className="mt-3 border-t border-[#eff0f2] pt-3">
                    <summary className="cursor-pointer text-[9px] font-semibold text-[#68717b]">Crear un árbol público (lo hace el mentor una vez)</summary>
                    <p className="mt-1 text-[9px] text-[#9299a1]">Profundidad 14 y buffer 64: 16,384 cNFTs por aproximadamente 0.22 SOL de renta. Cualquier wallet podrá emitir en él.</p>
                    <button type="button" onClick={() => void createTree()} disabled={busy !== null} className="mt-2 rounded-lg border border-[#e2e5e8] px-3 py-2 text-[9px] font-semibold text-[#555e68] hover:border-[#e60012] disabled:opacity-50">{busy === "create-tree" ? "Creando árbol…" : "Crear árbol público"}</button>
                  </details>
                </>
              )}
            </div>

            <div className="rounded-lg border border-[#edf0f2] p-4">
              <p className="text-[10px] font-bold text-[#555e68]">Progreso de clientes</p>
              <p className="mt-1 text-[9px] text-[#9299a1]">Los hitos se calculan con las cuentas Venta de este concesionario.</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {RECOGNITION_MILESTONES.map((milestone) => (
                  <div key={milestone} className="rounded-lg bg-[#f7f8fa] p-3 text-center">
                    <p className="text-[17px] font-bold text-[#252a30]">{milestone}</p>
                    <p className="text-[8px] text-[#858d96]">{milestone === 1 ? "compra" : "compras"}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-[9px] text-[#9299a1]">{customers.length} cliente(s) con ventas · {pending.length} reconocimiento(s) pendiente(s).</p>
              <p className="mt-2 text-[9px] text-[#9299a1]">Las ventas emiten automáticamente el cNFT en una segunda transacción. Si falla, el hito aparece aquí.</p>
            </div>
          </div>
        )}
      </section>

      {busy && busy !== "collection" && busy !== "create-tree" && <p className="rounded-lg bg-[#fff9ef] px-4 py-3 text-[10px] text-[#9a6a20]" role="status">Procesando reconocimiento cNFT… revisa tu wallet.</p>}
      {result && <p className="rounded-lg border border-[#ccebdc] bg-[#f0faf5] px-4 py-3 text-[10px] text-[#176b4b]" role="status">{result}</p>}
      {error && <p className="rounded-lg border border-[#f2d1d1] bg-[#fff5f5] px-4 py-3 text-[10px] text-[#c43d3d]" role="alert">{error}</p>}

      {onChainConfig && owner && (
        <RecognitionMilestoneUploader client={client} owner={owner} dealership={concesionario} cluster={cluster} config={onChainConfig} onSaved={onMilestonesSaved} />
      )}

      <section className="overflow-hidden rounded-xl border border-[#e9ebee] bg-white shadow-[0_2px_8px_rgba(24,32,40,0.025)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eff0f2] px-6 py-4">
          <div>
            <p className="text-[9px] font-bold tracking-[0.16em] text-[#e60012]">PENDIENTES</p>
            <h3 className="mt-1 text-[14px] font-bold text-[#252a30]">Clientes que ya alcanzaron un hito</h3>
            <p className="mt-1 text-[9px] text-[#9299a1]">{readyPending.length} listo(s) para emitir · {pending.length - readyPending.length} requieren wallet o metadata</p>
          </div>
          <button type="button" onClick={() => void issueAll()} disabled={busy !== null || readyPending.length === 0} className="rounded-lg bg-[#e60012] px-4 py-2.5 text-[10px] font-bold text-white hover:bg-[#c90010] disabled:cursor-not-allowed disabled:opacity-50">
            {busy === "batch" ? "Emitiendo lote…" : `Emitir todos los disponibles (${readyPending.length})`}
          </button>
        </div>
        {!cnftConfig ? (
          <p className="p-5 text-[10px] text-[#858d96]">Configura el árbol y la colección cNFT para consultar y emitir pendientes.</p>
        ) : pending.length === 0 ? (
          <p className="p-5 text-[10px] text-[#858d96]">No hay reconocimientos pendientes. Las próximas ventas los emitirán automáticamente.</p>
        ) : (
          <div className="divide-y divide-[#f0f1f3]">
            {pending.map(({ customer, milestone }) => {
              const key = recognitionKey(customer, milestone);
              const ready = Boolean(walletFor(customer, milestone) && onChainConfig?.milestones?.[milestone as RecognitionMilestone]?.metadataUri);
              return (
                <div key={key} className="flex flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold text-[#252a30]">{customer.name} · {milestone} {milestone === 1 ? "compra" : "compras"}</p>
                    <p className="mt-1 text-[9px] text-[#858d96]">{customer.purchases} ventas en este concesionario</p>
                    <input value={walletOverrides[key] ?? ""} onChange={(event) => setWalletOverrides((current) => ({ ...current, [key]: event.target.value }))} placeholder={customer.wallet ?? "Wallet destinataria"} spellCheck={false} className="mt-2 w-full max-w-xl rounded-lg border border-[#e2e5e8] px-3 py-2 font-mono text-[9px] outline-none focus:border-[#e60012]" />
                    {customer.wallet && <p className="mt-1 text-[9px] text-[#16845a]">Wallet vinculada: {shortAddress(customer.wallet)}</p>}
                  </div>
                  <button type="button" onClick={() => void issue(customer, milestone)} disabled={busy !== null || !ready} className="shrink-0 rounded-lg bg-[#e60012] px-4 py-2.5 text-[10px] font-bold text-white hover:bg-[#c90010] disabled:opacity-50">
                    {busy === key ? "Emitiendo…" : "Emitir cNFT"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-[#e9ebee] bg-white shadow-[0_2px_8px_rgba(24,32,40,0.025)]">
        <div className="flex items-center justify-between border-b border-[#eff0f2] px-6 py-4">
          <div>
            <p className="text-[9px] font-bold tracking-[0.16em] text-[#e60012]">EMITIDOS · DAS API</p>
            <h3 className="mt-1 text-[14px] font-bold text-[#252a30]">Reconocimientos comprimidos</h3>
          </div>
          <span className="rounded-md bg-[#f4f5f6] px-2 py-1 text-[9px] font-bold text-[#737b84]">{issued.length} assets</span>
        </div>
        {issued.length === 0 ? (
          <p className="p-5 text-[10px] text-[#858d96]">Todavía no hay cNFTs indexados en esta colección. El indexador puede tardar unos segundos.</p>
        ) : (
          <div className="divide-y divide-[#f0f1f3]">
            {issued.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 text-[10px] text-[#555e68]">
                <span className="font-semibold text-[#252a30]">Reconocimiento {item.milestone} {item.milestone === 1 ? "compra" : "compras"} · Cliente #{item.customerId}</span>
                <span className="text-[9px] text-[#858d96]">Owner {shortAddress(item.owner)}</span>
                <a href={getExplorerUrl(`address/${item.id}`)} target="_blank" rel="noopener noreferrer" className="font-mono text-[9px] text-[#e60012] underline decoration-dotted underline-offset-2">{shortAddress(item.id)} ↗</a>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
