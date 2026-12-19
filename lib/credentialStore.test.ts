import { describe, expect, it } from "vitest";
import { poolOptionsFromUrl } from "./credentialStore";

describe("credential database URL options", () => {
  it("keeps RSA key retrieval disabled unless the URL explicitly enables it", () => {
    const defaultOptions = poolOptionsFromUrl("mysql://tabletide:secret@localhost:3306/tabletide");
    const disabledOptions = poolOptionsFromUrl("mysql://tabletide:secret@localhost:3306/tabletide?allowPublicKeyRetrieval=false");
    const enabledOptions = poolOptionsFromUrl("mysql://tabletide:secret@localhost:3306/tabletide?allowPublicKeyRetrieval=true");

    expect(defaultOptions).not.toHaveProperty("allowPublicKeyRetrieval");
    expect(disabledOptions).not.toHaveProperty("allowPublicKeyRetrieval");
    expect(enabledOptions).toHaveProperty("allowPublicKeyRetrieval", true);
  });
});