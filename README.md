# MotoLedger — Reconocimientos cNFT con Metaplex Bubblegum V2

> [!TIP]
> **Quieres probarlo sin configurar nada:** abre **[https://moto-ledger-cnfts-bubblegum.vercel.app/](https://moto-ledger-cnfts-bubblegum.vercel.app/)**.
> La aplicación ya está desplegada en Vercel y conectada a Solana Devnet. Solo necesitas una wallet Solana compatible.

MotoLedger registra las ventas de cada concesionario en **Solana** y reconoce la fidelidad de sus clientes con **cNFTs (NFT comprimidos)** creados con **Metaplex Bubblegum V2**. Los reconocimientos se activan al alcanzar **1, 3 y 5 compras dentro del mismo concesionario**.

Cada reconocimiento es una **hoja de un árbol de Merkle**: no crea una cuenta NFT independiente, no paga renta por asset y se consulta mediante la **DAS API**. La configuración del árbol y de la colección vive en una **PDA on-chain**, así que la blockchain es la única fuente de verdad.

<p align="center">
  <img src="assets/moto-ledger-cnft-preview.png" alt="Dashboard de MotoLedger" width="100%">
</p>

> **Red:** Solana Devnet  
> **Programa Anchor:** [64dHKqRTBciEidqLJqCvTWEGWkR1QqyYDZgomMt9AWCj](https://explorer.solana.com/address/64dHKqRTBciEidqLJqCvTWEGWkR1QqyYDZgomMt9AWCj?cluster=devnet)  
> **App en producción:** [https://moto-ledger-cnfts-bubblegum.vercel.app/](https://moto-ledger-cnfts-bubblegum.vercel.app/)

---

## Contenido

- [Qué hace MotoLedger ahora](#qué-hace-motoledger-ahora)
- [Tecnologías](#tecnologías)
- [Cómo funciona el flujo cNFT](#cómo-funciona-el-flujo-cnft)
- [Probar la app desplegada](#probar-la-app-desplegada)
- [Configuración paso a paso](#configuración-paso-a-paso)
- [PDAs y fuente de verdad](#pdas-y-fuente-de-verdad)
- [Compatibilidad con proyectos anteriores](#compatibilidad-con-proyectos-anteriores)
- [Estado verificable en Devnet](#estado-verificable-en-devnet)
- [Ejecución local](#ejecución-local)
- [Seguridad y límites](#seguridad-y-límites)

## Qué hace MotoLedger ahora

- Registra ventas reales en cuentas Anchor del programa compartido.
- Calcula el progreso del cliente por **concesionario + cliente**, usando las cuentas `Venta` on-chain.
- Cuando se alcanza el hito 1, 3 o 5, emite un **cNFT Bubblegum V2** a la wallet del cliente.
- Mantiene la venta y la emisión en **dos transacciones separadas**: si el mint falla, la venta confirmada nunca se revierte y el hito queda en la cola de pendientes.
- Consulta y evita duplicados con la **DAS API** (`getAssetsByGroup`) y reconcilia mints recientes con `parseLeafFromMintV2Transaction`.
- Permite reemitir reconocimientos históricos desde **Reconocimientos NFT → Clientes que ya alcanzaron un hito**, de forma individual o por lote.
- Usa la wallet `WalletCliente` vinculada como destino, con un **campo opcional de override** en el formulario de ventas y en la lista de pendientes.
- Guarda el par **árbol/colección cNFT** en la PDA `ConfiguracionCnft`, vinculada al owner y al concesionario. Ya no depende de `localStorage`.

> El código de Metaplex Core se conserva como compatibilidad con proyectos anteriores, pero **el flujo principal de reconocimientos es cNFT/Bubblegum V2**.

## Tecnologías

| Capa         | Tecnología                                                        | Uso en MotoLedger                                                                                             |
| ------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Frontend     | **Next.js 16**, React 19, TypeScript, Tailwind CSS 4              | Dashboard de concesionario, ventas y reconocimientos.                                                         |
| Blockchain   | **Solana**, `@solana/kit` 8, Wallet Standard                      | Conexión de wallet, envío de transacciones y lectura de cuentas.                                              |
| Programa     | **Anchor**, clientes generados con **Codama**                     | Cuentas `Venta`, `Cliente`, `Concesionario`, `WalletCliente` y las PDA de reconocimientos.                    |
| cNFT         | **Metaplex Bubblegum V2** (`mpl-bubblegum` 5.x)                   | `createTreeV2`, `mintV2`, hojas del árbol y reconciliación de mints.                                          |
| Colección    | **Metaplex Core** (`mpl-core` 1.x)                                | Colección del concesionario con plugin `BubblegumV2`.                                                         |
| Umi          | **Umi 1.x** + `umi-bundle-defaults`                               | Construcción de instrucciones Metaplex; se convierten a `@solana/kit` para que las firme la wallet conectada. |
| Indexación   | **DAS API** con RPC de [Helius](https://www.helius.dev/es) Devnet | Listar cNFTs emitidos y detectar duplicados.                                                                  |
| Metadata     | **Pinata / IPFS**                                                 | Imágenes y JSON públicos de la colección y de los tres hitos.                                                 |
| Fidelización | **Token-2022** (TokenMetadata)                                    | Puntos de lealtad complementarios; no sustituyen al reconocimiento cNFT.                                      |
| Despliegue   | **Vercel**                                                        | Aplicación pública en `https://moto-ledger-cnfts-bubblegum.vercel.app/`.                                      |

## Cómo funciona el flujo cNFT

```mermaid
flowchart TD
    A[Owner registra concesionario y ventas] --> B[PDA ConfiguracionCnft guarda árbol y colección]
    B --> C[Metadata de hitos en IPFS y URIs en ReconocimientoColeccion]
    C --> D[Se confirma una venta]
    D --> E{¿Hito 1, 3 o 5?}
    E -- No --> A
    E -- Sí --> F[¿Hay wallet destino y metadata?]
    F -- No --> G[Hito queda pendiente]
    F -- Sí --> H[Transacción 1: Venta on-chain]
    H --> I[Transacción 2: mintV2 en el árbol Bubblegum V2]
    I --> J{DAS API indexa la hoja}
    J -- Sí --> K[cNFT visible en Reconocimientos emitidos]
    J -- No / fallo --> G
    G --> L[Emisión manual o por lote desde Reconocimientos]
```

1. **Árbol público:** se crea con profundidad 14 y buffer 64 (capacidad de 16,384 cNFTs). Su dirección se comparte y se valida antes de guardarse.
2. **Colección cNFT:** cada concesionario crea una colección Core con el plugin `BubblegumV2`, o reutiliza una existente ya verificada. La dirección se guarda en `ConfiguracionCnft`.
3. **Metadata de los hitos:** cada hito tiene su propia imagen JPG y su JSON público en IPFS. Las tres URI se guardan en `ReconocimientoColeccion` sin cambiar su layout.
4. **Venta:** se registra primero. MotoLedger cuenta las ventas previas del cliente en ese concesionario para saber si corresponde el hito 1, 3 o 5.
5. **Destino:** se usa la `WalletCliente` vinculada o el override opcional del formulario. Sin wallet, la venta se guarda igual y el reconocimiento queda pendiente.
6. **Emisión:** se prepara `mintV2` y la wallet owner aprueba una **segunda transacción**. El `idCliente` se codifica en base36 dentro del nombre del cNFT para poder identificar duplicados vía DAS.
7. **Indexación:** DAS es asíncrono. La app reintenta la lectura y, si la transacción ya confirmó pero DAS aún no muestra el asset, usa `parseLeafFromMintV2Transaction` para reconciliarlo.

**La venta nunca depende del mint.** Un error en Bubblegum V2, en el RPC DAS o en la wallet destino no deshace la venta: el hito aparece en **Pendientes** para reintentarlo después.

## Probar la app desplegada

1. Abre **[https://moto-ledger-cnfts-bubblegum.vercel.app/](https://moto-ledger-cnfts-bubblegum.vercel.app/)**.
2. Selecciona **Devnet** y conecta una wallet Solana.
3. Elige un concesionario de demostración y abre **Reconocimientos NFT** para ver el árbol, la colección, los hitos y los cNFTs indexados.
4. En **Ventas**, registra una venta para un cliente con wallet disponible. Si completa un hito, verás el cNFT en el panel de confirmación y en **Emitidos**.
5. Abre el asset en Solana Explorer desde la lista de reconocimientos comprimidos.

No necesitas Pinata, Helius ni variables de entorno para esta prueba: el despliegue público ya las tiene configuradas.

## Configuración paso a paso

Estos pasos son necesarios solo si quieres **montar tu propia instancia**. Si solo quieres probar, usa la URL de arriba.

### 1. Variables de entorno

Copia `.env.example` a `.env.local` y configura:

```env
PINATA_JWT=tu_jwt_privado_de_pinata
NEXT_PUBLIC_GATEWAY_URL=https://tu-gateway.mypinata.cloud
NEXT_PUBLIC_DAS_RPC_URL=https://devnet.helius-rpc.com/?api-key=TU_API_KEY
```

| Variable                  | Uso                                                                                  | Exposición                                                           |
| ------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `PINATA_JWT`              | Autoriza las cargas de imágenes y JSON a Pinata desde la ruta del servidor.          | **Privada. Nunca usar prefijo `NEXT_PUBLIC_`.**                      |
| `NEXT_PUBLIC_GATEWAY_URL` | Gateway HTTPS público para resolver CIDs de IPFS y recuperar imágenes desde el JSON. | Pública.                                                             |
| `NEXT_PUBLIC_DAS_RPC_URL` | RPC con soporte DAS para listar y consultar cNFTs (Helius Devnet en el ejemplo).     | Pública en el bundle del navegador: usa una clave limitada a Devnet. |

`NEXT_PUBLIC_DAS_RPC_URL` debe apuntar a un RPC **compatible con DAS**, no a un RPC estándar de Solana. Crea una cuenta en [Helius](https://www.helius.dev/es), genera una API key para **Devnet** y copia su endpoint con DAS habilitado (`https://devnet.helius-rpc.com/?api-key=TU_API_KEY`). La DAS API es la que permite consultar los cNFTs de una colección con `getAssetsByGroup` y comprobar duplicados antes de emitir. Como la variable viaja al navegador, usa una clave limitada a Devnet.

En Vercel, agrega las mismas variables en **Project Settings → Environment Variables** y haz un nuevo deployment. Sin `NEXT_PUBLIC_DAS_RPC_URL`, el dashboard avisará y no podrá listar ni evitar duplicados.

### 2. Wallet owner y concesionario

- Conecta la wallet **owner** autorizada del concesionario.
- Registra el concesionario si aún no existe y selecciónalo en el dashboard.
- La wallet owner debe tener SOL de Devnet para comisiones y rentas del árbol/colección.
- Vincula la `WalletCliente` de cada cliente en **Clientes**. Es el destino por defecto del cNFT.

### 3. Árbol y colección cNFT

En **Reconocimientos NFT**:

1. Pega la dirección de un árbol público existente y pulsa **Validar árbol**, o despliega uno con **Crear árbol público**.
2. Genera y sube la metadata de la colección (**Automática** o **Personalizada**) para obtener la URL HTTPS del JSON.
3. Pulsa **Crear colección Bubblegum V2**. La app crea la colección Core con el plugin `BubblegumV2` y después escribe árbol + colección en la PDA `ConfiguracionCnft`.
4. Si la colección ya existe, usa **Usar una colección que ya creaste**; la app verifica que tenga `BubblegumV2` y actualiza la PDA.
5. Para cambiar el par árbol/colección más adelante, usa **Cambiar árbol/colección**. La PDA se actualiza on-chain con la instrucción `configurar_cnft`.

### 4. Metadata de los tres hitos

Sube las tres imágenes y sus JSON desde **METADATA IPFS · Imágenes de los hitos**:

| Hito  | Nombre                | Significado                                                 |
| ----- | --------------------- | ----------------------------------------------------------- |
| **1** | **PRIMERA COMPRA**    | Primera compra registrada del cliente en ese concesionario. |
| **3** | **CLIENTE FRECUENTE** | Tres compras en el mismo concesionario.                     |
| **5** | **CLIENTE DESTACADO** | Cinco compras en el mismo concesionario.                    |

<p align="center">
  <img src="assets/recognitions/milestone-1.jpg" alt="Hito 1: Primera compra" width="220">
  <img src="assets/recognitions/milestone-3.jpg" alt="Hito 3: Cliente frecuente" width="220">
  <img src="assets/recognitions/milestone-5.jpg" alt="Hito 5: Cliente destacado" width="220">
</p>

Puedes usar los JPG incluidos en `assets/recognitions/` o seleccionar los tuyos. La vista previa muestra la imagen elegida al instante; si la metadata ya estaba subida, la imagen se recupera desde el JSON de IPFS. Las URI quedan guardadas en `hito1MetadataUri`, `hito3MetadataUri` y `hito5MetadataUri` de `ReconocimientoColeccion`.

### 5. Emitir reconocimientos

- **Automático:** confirma una venta que alcance un hito. El owner firma la segunda transacción de mint.
- **Pendientes:** en **Clientes que ya alcanzaron un hito**, usa **Emitir cNFT** o **Emitir todos los disponibles**. Puedes escribir una wallet destino en cada fila como override.
- **Duplicados:** antes de emitir se consulta DAS; si la indexación va retrasada, se reintenta y se verifica la hoja con la firma de la transacción.

### 6. Actualizar el programa (solo mantenimiento)

El programa compartido se actualiza con el keypair `owner-keypair.json` como upgrade authority:

```bash
solana program deploy target/deploy/registro.so \
  --program-id 64dHKqRTBciEidqLJqCvTWEGWkR1QqyYDZgomMt9AWCj \
  --upgrade-authority ~/.config/solana/owner-keypair.json \
  --url devnet
```

No uses `anchor deploy` con el keypair regenerado en `target/deploy/registro-keypair.json`: crearía un Program ID nuevo. Tras un cambio en el programa, regenera clientes con `npx codama run js` y actualiza `idl.json`.

## PDAs y fuente de verdad

| Cuenta                    | Seeds / relación                                | Responsabilidad                                                                                                                                  |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ConfiguracionCnft`       | `[b"configuracion_cnft", concesionario, owner]` | **Fuente de verdad del cNFT:** árbol, colección y bump. Creada con `init_if_needed`; solo firma el owner del concesionario y puede actualizarse. |
| `ReconocimientoColeccion` | `[b"reconocimiento_coleccion", concesionario]`  | Conserva la colección histórica, la metadata de colección y las URI de los hitos. **Su layout no ha cambiado.**                                  |
| `WalletCliente`           | Asociada al `Cliente`                           | Wallet destino por defecto del reconocimiento. El override es solo del formulario, no una cuenta nueva.                                          |
| `Venta`                   | Cuenta on-chain por venta                       | Base para calcular el progreso de 1, 3 y 5 compras.                                                                                              |

> La colección de `ConfiguracionCnft` puede diferir de la colección antigua de `ReconocimientoColeccion`. Eso es esperado: la cuenta antigua se conserva para no romper proyectos previos y seguir guardando las URI de los hitos. Para emitir cNFTs se usa siempre la colección de la PDA cNFT.

## Compatibilidad con proyectos anteriores

- No se modificó el tamaño ni el layout de ninguna cuenta existente.
- Las instrucciones anteriores siguen disponibles.
- Se agregó una única PDA auxiliar (`ConfiguracionCnft`) y la instrucción `configurar_cnft`.
- La configuración ya no se guarda en `localStorage`: owner y concesionario determinan la PDA en Solana.
- El flujo Metaplex Core permanece en el código como compatibilidad, pero no interviene en la emisión de reconocimientos actual.

## Estado verificable en Devnet

| Recurso                             | Dirección / enlace                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Programa MotoLedger                 | [64dHK…AWCj](https://explorer.solana.com/address/64dHKqRTBciEidqLJqCvTWEGWkR1QqyYDZgomMt9AWCj?cluster=devnet)                                                |
| PDA `ConfiguracionCnft`             | [28BFeRT…igx](https://explorer.solana.com/address/28BFeRT2AXLkGXs9WgbLZa5XUk232n6uvh8k8j6M9igx?cluster=devnet)                                               |
| Árbol público Bubblegum V2          | [9GucsTwa…uxw](https://explorer.solana.com/address/9GucsTwa7Z4gbfwffMNAR6zFE1vHeaFnsDD7ZNzdFuxw?cluster=devnet) · profundidad 14, buffer 64                  |
| Colección cNFT                      | [2ejjn6TP…j8](https://explorer.solana.com/address/2ejjn6TPvZ9dcWzG2SkrZJBun7L4rqSdXEU8PKgeTGj8?cluster=devnet)                                               |
| `ReconocimientoColeccion` histórico | [Fk35Fkw…Vgp](https://explorer.solana.com/address/Fk35Fkw77qzSjCjKFJbiCnyp4RGJCndM1d2TLKFJwVgp?cluster=devnet) · conserva la colección anterior `44B2mka…xC` |
| Aplicación                          | [https://moto-ledger-cnfts-bubblegum.vercel.app/](https://moto-ledger-cnfts-bubblegum.vercel.app/)                                                           |

## Ejecución local

Requisitos: Node.js 24 o superior, npm y una wallet compatible con Solana.

```bash
git clone https://github.com/neocarvajal/moto-ledger-cNFTs-bubblegum-v2.git
cd moto-ledger-cNFTs-bubblegum-v2
npm install
cp .env.example .env.local   # completa las variables descritas arriba
npm run dev
```

Abre [http://localhost:3000](http://localhost:3000).

Comprobaciones disponibles:

```bash
npm run typecheck
npm run lint
npm run build
npm run test
```

## Seguridad y límites

- No incluyas claves privadas, frases semilla ni `PINATA_JWT` en el repositorio. `NEXT_PUBLIC_DAS_RPC_URL` es público en el navegador: usa una clave restringida a Devnet.
- No publiques datos personales de los clientes en los JSON de metadata; el ID del cliente viaja codificado en base36 en el nombre del cNFT.
- Las URI de metadata e imágenes son públicas y pueden ser consultadas por quien conozca el CID.
- La wallet owner debe revisar y aprobar cada transacción de configuración y emisión.
- DAS indexa de forma asíncrona: un cNFT recién minteado puede tardar unos segundos en aparecer en **Emitidos**.
- El control de hitos y duplicados se hace en el cliente con datos on-chain y DAS; no es una restricción anti-fraude impuesta dentro del programa Anchor.
- Solana es la fuente de verdad para ventas, wallets vinculadas, configuración cNFT y reconocimientos emitidos.
