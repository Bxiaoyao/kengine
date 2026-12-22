import { spawn } from "node:child_process";
import { isIP } from "node:net";
import { serve } from "@hono/node-server";
import type { Config } from "../config.js";
import { openDatabase, Repository } from "../db/index.js";
import { createApp } from "./app.js";

interface ServeOptions {
  port: number;
  host: string;
  open: boolean;
}

function listenHost(value: string): string {
  const host = value.trim().replace(/^\[([^\]]+)\]$/u, "$1");
  if (!isIP(host) && !/^(?=.{1,253}$)[a-z\d](?:[a-z\d.-]*[a-z\d])?$/iu.test(host)) {
    throw new Error("--host 需要使用有效的主机名或 IP 地址");
  }
  return host;
}

function accessAddress(host: string, port: number): string {
  const accessHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const authority = isIP(accessHost) === 6 ? `[${accessHost}]` : accessHost;
  return new URL(`http://${authority}:${port}/`).href;
}

function openBrowser(address: string): void {
  const platform = process.platform;
  const application = platform === "win32" ? "rundll32.exe" : platform === "darwin" ? "open" : "xdg-open";
  const args = platform === "win32" ? ["url.dll,FileProtocolHandler", address] : [address];
  const browser = spawn(application, args, { detached: true, stdio: "ignore", windowsHide: true });
  browser.on("error", () => console.error("无法自动打开浏览器，可在地址栏打开上方工作台地址。"));
  browser.unref();
}

export async function startServer(config: Config, options: ServeOptions): Promise<void> {
  const host = listenHost(options.host);
  const database = openDatabase(config.databasePath);
  try {
    const app = createApp({ repo: new Repository(database), config, host, allowedHosts: config.allowedHosts });
    const server = serve({
      fetch: app.fetch, hostname: host, port: options.port, overrideGlobalObjects: false,
    }, ({ port }) => {
      const address = accessAddress(host, port);
      console.log(`Kengine 工作台 ${address}`);
      if (options.open) openBrowser(address);
    });
    const stop = () => { server.close(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("close", resolve);
        server.once("error", reject);
      });
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  } finally {
    database.close();
  }
}
