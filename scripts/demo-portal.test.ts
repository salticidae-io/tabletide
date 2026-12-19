import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { verifyToken } from "../lib/token";
import { createDemoPortal, demoTargetsFromEnv } from "./demo-portal.mjs";

const secret = "test-secret-with-more-than-thirty-two-characters";
const target = {
  id: "mysql",
  label: "MySQL · demo",
  connection: {
    kind: "inline",
    engine: "mysql",
    host: "demo-mysql",
    port: 3306,
    user: "demo",
    password: "demo-password",
    database: "demo",
  },
} as const;

const servers: Array<ReturnType<typeof createDemoPortal>> = [];

async function requestPortal(options: Parameters<typeof createDemoPortal>[0], path = "/") {
  const server = createDemoPortal(options);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${address.port}${path}`);
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    server.close();
    await once(server, "close");
  }));
});

describe("demo portal", () => {
  it("renders a pre-filled token accepted by the application and a sign-in form", async () => {
    const response = await requestPortal({
      secret,
      appUrl: "http://localhost:3000",
      targets: [target],
      readOnly: true,
      lifetimeSeconds: 300,
    });
    const html = await response.text();
    const token = html.match(/<textarea[^>]*>([^<]+)<\/textarea>/)?.[1];

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("form-action http://localhost:3000");
    expect(token).toBeDefined();
    expect(html).toContain('<form method="get" action="http://localhost:3000/auth">');
    expect(html).toContain(`<input type="hidden" name="token" value="${token}">`);

    expect(verifyToken(token ?? "", secret, { maxLifetimeSeconds: 600 })).toMatchObject({
      readOnly: true,
      target: {
        kind: "inline",
        engine: "mysql",
        host: "demo-mysql",
        port: 3306,
        user: "demo",
        password: "demo-password",
        database: "demo",
      },
    });
  });

  it("mints a different one-time token for every page request", async () => {
    const options = { secret, appUrl: "http://localhost:3000", targets: [target], readOnly: true, lifetimeSeconds: 300 };
    const first = await (await requestPortal(options)).text();
    const second = await (await requestPortal(options)).text();

    expect(first.match(/<textarea[^>]*>([^<]+)<\/textarea>/)?.[1]).not.toBe(
      second.match(/<textarea[^>]*>([^<]+)<\/textarea>/)?.[1],
    );
  });

  it("escapes configured values in HTML attributes", async () => {
    const response = await requestPortal({
      secret,
      appUrl: "https://tabletide.example.test/demo&from=local",
      targets: [target],
      readOnly: true,
      lifetimeSeconds: 300,
    });
    const html = await response.text();

    expect(html).toContain('action="https://tabletide.example.test/demo&amp;from=local/auth"');
    expect(html).not.toContain('action="https://tabletide.example.test/demo&from=local/auth"');
  });

  it("serves a health check and returns not found for other paths", async () => {
    const options = { secret, appUrl: "http://localhost:3000", targets: [target], readOnly: true, lifetimeSeconds: 300 };

    expect((await requestPortal(options, "/healthz")).status).toBe(200);
    expect((await requestPortal(options, "/missing")).status).toBe(404);
  });
});

describe("demo target environment", () => {
  it("omits unset targets and maps configured MySQL and ClickHouse targets", () => {
    expect(demoTargetsFromEnv({})).toEqual([]);
    expect(demoTargetsFromEnv({
      DEMO_MYSQL_HOST: "mysql",
      DEMO_MYSQL_PORT: "3307",
      DEMO_MYSQL_USER: "mysql-user",
      DEMO_MYSQL_PASSWORD: "mysql-password",
      DEMO_MYSQL_DATABASE: "mysql-db",
      DEMO_CLICKHOUSE_HOST: "clickhouse",
      DEMO_CLICKHOUSE_USER: "ch-user",
      DEMO_CLICKHOUSE_PASSWORD: "ch-password",
      DEMO_CLICKHOUSE_DATABASE: "ch-db",
    })).toEqual([
      {
        id: "mysql",
        label: "MySQL · mysql-db",
        connection: {
          kind: "inline",
          engine: "mysql",
          host: "mysql",
          port: 3307,
          user: "mysql-user",
          password: "mysql-password",
          database: "mysql-db",
        },
      },
      {
        id: "clickhouse",
        label: "ClickHouse · ch-db",
        connection: {
          kind: "inline",
          engine: "clickhouse",
          host: "clickhouse",
          port: 8123,
          user: "ch-user",
          password: "ch-password",
          database: "ch-db",
        },
      },
    ]);
  });
});