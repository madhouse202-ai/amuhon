// Only concurrent reads share a response. Never retain completed rights decisions.
const pending = new Map<string, Promise<Response>>();

async function read(url: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30000) });
      if (attempt || ![500, 502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 700));
  }
}

export async function requestCatalog(url: string) {
  let result = pending.get(url);
  if (!result) {
    result = read(url).finally(() => pending.delete(url));
    pending.set(url, result);
  }
  return (await result).clone();
}
