// A stand-in dApp for trying Lute's modal pages (connect, sign, sign in, add
// network) in the web app, at any popup size. It speaks lute-connect's web
// protocol: open the page, wait for "ready", post the one request, log the
// replies. Served by `npm run dev` at /dev/dapp.html; never built.
import canonicalize from "canonicalize";
import {
  Algodv2,
  assignGroupID,
  decodeAddress,
  encodeUnsignedTransaction,
  isValidAddress,
  makePaymentTxnWithSuggestedParamsFromObject,
} from "algosdk";
import networks from "@/data/networks.json";

// Same origin as Lute: the sign-in domain check then matches this host.
const LUTE = location.origin;

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const networkEl = $<HTMLSelectElement>("network");
const addrEl = $<HTMLInputElement>("addr");
const sizeEl = $<HTMLSelectElement>("size");
const countEl = $<HTMLInputElement>("count");
const nameEl = $<HTMLInputElement>("name");
const logEl = $<HTMLPreElement>("log");

for (const n of networks) {
  networkEl.add(new Option(n.name, n.name, false, n.name === "TestNet"));
}
const network = () => networks.find((n) => n.name === networkEl.value)!;

function log(label: string, value?: unknown) {
  const body =
    value === undefined
      ? ""
      : " " +
        JSON.stringify(
          value,
          (_, v) => (v instanceof Uint8Array ? `<${v.toBase64()}>` : v),
          2
        );
  logEl.textContent = `${new Date().toLocaleTimeString()} ${label}${body}\n${logEl.textContent}`;
}

/** The address field, or a logged error. */
function address() {
  const addr = addrEl.value.trim();
  if (isValidAddress(addr)) return addr;
  log("Enter an account address, or Connect first.");
  return undefined;
}

let stop: (() => void) | undefined;

/**
 * Opens a Lute page in a popup and sends `request` once it is ready, as
 * lute-connect does. `onReply` gets every later message from the popup.
 */
function open(page: string, request: unknown, onReply?: (data: any) => void) {
  stop?.();
  const [width, height] = sizeEl.value.split("x");
  const win = window.open(
    `${LUTE}/${page}`,
    nameEl.value,
    `width=${width},height=${height},left=${screenX + 100},top=${screenY + 100}`
  );
  if (!win) return log("Popup blocked.");
  log(`opened /${page} (${width} × ${height})`);

  function onMessage(event: MessageEvent) {
    if (event.source !== win || event.origin !== LUTE) return;
    const data = event.data;
    if (data?.action === "ready") {
      log("← ready; → request", request);
      win!.postMessage(request, LUTE);
      return;
    }
    log(`← ${data?.action}`, data);
    onReply?.(data);
  }
  window.addEventListener("message", onMessage);
  const timer = setInterval(() => {
    if (win.closed) {
      log(`/${page} closed`);
      stop?.();
    }
  }, 500);
  stop = () => {
    window.removeEventListener("message", onMessage);
    clearInterval(timer);
    stop = undefined;
  };
}

$("connect").onclick = () =>
  open(
    "connect",
    { action: "network", genesisID: network().genesisID },
    (data) => {
      if (data.action === "connect" && data.addrs?.[0]) {
        addrEl.value = data.addrs[0];
      }
    }
  );

/**
 * The network's transaction params. Like the app, falls back to the public
 * node when the primary refuses: the 4160 Nodely nodes allow lute.app's
 * origin only, so they answer 403 on localhost.
 */
async function transactionParams(n: ReturnType<typeof network>) {
  const nodes = [n.algod, ...(n.fallback ? [n.fallback.algod] : [])];
  for (const [i, node] of nodes.entries()) {
    try {
      const algod = new Algodv2(node.token, node.url, node.port);
      return await algod.getTransactionParams().do();
    } catch (err: any) {
      if (i === nodes.length - 1) throw err;
      log(`${node.url} failed (${err.message}); trying the fallback`);
    }
  }
  throw Error("No node");
}

// A group of 0 ALGO payments to self, with real params from the network.
$("sign").onclick = async () => {
  const addr = address();
  if (!addr) return;
  const n = network();
  try {
    const suggestedParams = await transactionParams(n);
    const count = Math.min(16, Math.max(1, Number(countEl.value) || 1));
    const txns = Array.from({ length: count }, (_, i) =>
      makePaymentTxnWithSuggestedParamsFromObject({
        sender: addr,
        receiver: addr,
        amount: 0,
        note: new TextEncoder().encode(`Lute dev dApp ${i + 1}/${count}`),
        suggestedParams,
      })
    );
    if (count > 1) assignGroupID(txns);
    const request = txns.map((t) => ({
      txn: encodeUnsignedTransaction(t).toBase64(),
    }));
    open("sign", { action: "sign", txns: request });
  } catch (err: any) {
    log(`Could not reach ${n.name}: ${err.message}`);
  }
};

// Sign-In with Algorand for an ed25519 account, from this host.
$("auth").onclick = async () => {
  const addr = address();
  if (!addr) return;
  const domain = location.host;
  const siwa = {
    domain,
    account_address: addr,
    uri: location.origin,
    version: "1",
    chain_id: "283",
    type: "ed25519",
    statement: "Sign in to the Lute dev dApp.",
    nonce: crypto.randomUUID(),
    "issued-at": new Date().toISOString(),
  };
  const json = canonicalize(siwa)!;
  const domainHash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(domain)
  );
  open("auth", {
    action: "data",
    stdSignData: {
      data: new TextEncoder().encode(json).toBase64(),
      signer: decodeAddress(addr).publicKey,
      domain,
      authenticatorData: new Uint8Array(domainHash),
    },
    metadata: { scope: 1, encoding: "base64" },
  });
};

// A new network each time, on the LocalNet node, so it is never a duplicate.
$("network-add").onclick = () => {
  const local = networks.find((n) => n.name === "LocalNet")!;
  const id = Date.now().toString(36);
  open("network", {
    action: "network",
    network: {
      name: `Dev ${id}`,
      genesisID: `dev-${id}`,
      algod: local.algod,
      explorer: local.explorer,
    },
  });
};

$("clear").onclick = () => (logEl.textContent = "");
