import { describe, expect, it } from "vitest";
import { safeRedirectUrl } from "./safeRedirect";

const ORIGIN = "https://app.test";
const go = (next: string | null) => safeRedirectUrl(next, ORIGIN).href;

describe("safeRedirectUrl", () => {
  it("follows a path on our own origin", () => {
    expect(go("/auth/reset?x=1")).toBe("https://app.test/auth/reset?x=1");
  });

  it.each([null, "", "//evil.com", "/\\evil.com", "/\t/evil.com", "https://evil.com", "javascript:alert(1)", "evil.com"])(
    "sends %j home",
    (next) => {
      expect(go(next)).toBe("https://app.test/");
    },
  );
});
