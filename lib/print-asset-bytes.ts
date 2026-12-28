export type PrintIdentity = {
  storagePath: string;
  contentType: string;
  size: number;
  sha256: string;
};

export type PrintDownload = {
  signedUrl: string;
  fileName: string;
  identity: PrintIdentity;
};

export const MAX_PRINT_BYTES = 40_000_000;

// Never follow a redirect or trust Content-Length in place of counting the actual bytes.
export async function readPrintBytes(download: PrintDownload, consume: (chunk:Uint8Array)=>void) {
  const {size,contentType,sha256}=download.identity;
  if (!Number.isSafeInteger(size) || size<1 || size>MAX_PRINT_BYTES || !/^[a-f0-9]{64}$/.test(sha256))
    throw Error("PRINT_IDENTITY");
  const response=await fetch(download.signedUrl,{
    cache:"no-store",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",
    signal:AbortSignal.timeout(30000),
  });
  const reader=response.body?.getReader();
  if (!reader) throw Error("PRINT_UNAVAILABLE");
  let received=0;
  try {
    if (response.status!==200 || response.headers.get("content-type")?.split(";")[0]!==contentType)
      throw Error("PRINT_RESPONSE");
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      received+=value.byteLength;
      if (received>size) throw Error("PRINT_SIZE");
      consume(value);
    }
    if (received!==size) throw Error("PRINT_SIZE");
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

// Browser only. The bytes released to the operator are the ones that were hashed.
export async function verifiedPrintBlob(download: PrintDownload) {
  const {size,contentType,sha256}=download.identity;
  if (!Number.isSafeInteger(size) || size<1 || size>MAX_PRINT_BYTES) throw Error("PRINT_SIZE");
  const bytes=new Uint8Array(size);
  let offset=0;
  await readPrintBytes(download,chunk=>{bytes.set(chunk,offset);offset+=chunk.length;});
  const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  if (Array.from(hash,b=>b.toString(16).padStart(2,"0")).join("")!==sha256) throw Error("PRINT_HASH");
  return new Blob([bytes],{type:contentType});
}
