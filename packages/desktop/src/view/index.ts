import { Electroview } from "electrobun/view"
import type { DesktopRPCSchema } from "../shared/rpc-types.js"

const rpc = Electroview.defineRPC<DesktopRPCSchema>({
  maxRequestTime: 30_000,
  handlers: { requests: { ping: () => "pong" }, messages: {} },
})
new Electroview({ rpc })

Object.defineProperty(window, "peerViewDesktop", {
  value: { apiRequest: rpc.request.apiRequest },
})
