import type { ElectrobunConfig } from "electrobun"

export default {
  app: {
    name: "PeerView",
    identifier: "dev.peerview.desktop",
    version: "0.1.0",
  },
  build: {
    mainProcess: "bun",
    bun: {
      entrypoint: "src/bun/index.ts",
    },
    views: {
      bridge: {
        entrypoint: "src/view/index.ts",
        format: "iife",
      },
    },
    mac: {
      icons: "icon.iconset",
    },
    win: {
      icon: "icon.ico",
    },
    linux: {
      icon: "icon.png",
    },
  },
  runtime: {
    exitOnLastWindowClosed: true,
  },
} satisfies ElectrobunConfig
