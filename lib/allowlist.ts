import { isIP, BlockList } from "node:net";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { getConfig } from "./config";
import { AppError } from "./errors";

export type ResolvedAddress = {
  readonly address: string;
  readonly family: 4 | 6;
};

export type HostResolver = (host: string) => Promise<readonly ResolvedAddress[]>;

const DNS_TIMEOUT_MS = 5_000;

function compileAllowList(networks: readonly string[]): BlockList {
  const blockList = new BlockList();

  for (const entry of networks) {
    const [address, prefixText, ...extra] = entry.split("/");
    const family = isIP(address ?? "");
    if (extra.length > 0 || family === 0) {
      throw new AppError(500, "INVALID_ALLOW_LIST", "The configured database IP allow-list is invalid.");
    }

    const maxPrefix = family === 4 ? 32 : 128;
    if (prefixText !== undefined && !/^\d+$/.test(prefixText)) {
      throw new AppError(500, "INVALID_ALLOW_LIST", "The configured database IP allow-list is invalid.");
    }
    const prefix = prefixText === undefined ? maxPrefix : Number(prefixText);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      throw new AppError(500, "INVALID_ALLOW_LIST", "The configured database IP allow-list is invalid.");
    }

    blockList.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
  }

  return blockList;
}

async function lookupAll(host: string): Promise<readonly ResolvedAddress[]> {
  let timer: NodeJS.Timeout | undefined;
  let addresses: LookupAddress[];
  try {
    addresses = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS lookup timed out")), DNS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  return addresses.flatMap((entry) => {
    const family = isIP(entry.address);
    return family === 4 || family === 6 ? [{ address: entry.address, family }] : [];
  });
}

function isAllowed(address: ResolvedAddress, blockList: BlockList): boolean {
  return blockList.check(address.address, address.family === 4 ? "ipv4" : "ipv6");
}

export async function resolveAllowedHost(
  host: string,
  networks: readonly string[],
  resolver: HostResolver = lookupAll,
): Promise<ResolvedAddress> {
  const blockList = compileAllowList(networks);
  if (networks.length === 0) {
    throw new AppError(403, "DATABASE_HOST_DENIED", "The database host is not allowed.");
  }

  const directFamily = isIP(host);
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = directFamily === 4 || directFamily === 6
      ? [{ address: host, family: directFamily }]
      : await resolver(host);
  } catch (error) {
    throw new AppError(403, "DATABASE_HOST_DENIED", "The database host is not allowed.", { cause: error });
  }

  const firstAddress = addresses[0];
  if (firstAddress === undefined || addresses.some((address) => !isAllowed(address, blockList))) {
    throw new AppError(403, "DATABASE_HOST_DENIED", "The database host is not allowed.");
  }

  return firstAddress;
}

export async function assertConfiguredHostAllowed(host: string): Promise<ResolvedAddress> {
  return resolveAllowedHost(host, getConfig().allowedDbNetworks);
}