type DesktopWindow = Window & {
  peerViewDesktop?: {
    apiRequest(params: {
      method: string;
      path: string;
      body?: unknown;
    }): Promise<{ status: number; body: unknown }>;
  };
};

export function isDesktop(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.desktop === "true";
}

export async function desktopFetch(path: string, init?: RequestInit): Promise<Response> {
  const bridge = (window as DesktopWindow).peerViewDesktop;
  if (!bridge) {
    throw new Error("PeerView desktop RPC bridge is unavailable.");
  }

  const { status, body } = await bridge.apiRequest({
    method: init?.method ?? "GET",
    path,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  const hasBody = status !== 204 && status !== 205 && status !== 304;
  return new Response(hasBody ? JSON.stringify(body) : null, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
