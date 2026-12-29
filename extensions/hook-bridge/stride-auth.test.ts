import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { STRIDE_AUTH_FILE, readAuth, readStrideAuth } from "./stride-auth.ts";

// Every credential in this file is a fake, in-test literal. Nothing here is a
// real token, and no fixture is read from the developer's own .stride_auth.md.
const FAKE_PROD = "tok-fixture-production-not-a-credential";
const FAKE_LOCAL = "tok-fixture-local-not-a-credential";
const TOKEN_LINE = "- **API Token:** `" + FAKE_PROD + "`";
const NOTHING = { apiBase: "", token: "" };

function withTmp(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stride-pi-auth-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeAuth(dir: string, body: string): void {
  fs.writeFileSync(path.join(dir, STRIDE_AUTH_FILE), body);
}

describe("readStrideAuth", () => {
  it("selects the production token even though the local one comes first", () => {
    withTmp((dir) => {
      // Ordered exactly like the real file: Local BEFORE the production line.
      writeAuth(
        dir,
        [
          "# Stride API Authentication",
          "",
          "- **API URL:** `https://stride.test`",
          "- **Local API Token:** `" + FAKE_LOCAL + "`",
          "- **API Token:** `" + FAKE_PROD + "`",
          "- **Token Name:** Fixture",
          "",
        ].join("\n"),
      );
      const auth = readStrideAuth(dir);
      assert.equal(auth.apiBase, "https://stride.test");
      assert.equal(auth.token, FAKE_PROD);
      assert.notEqual(auth.token, FAKE_LOCAL);
    });
  });

  it("still selects the production token when it comes first", () => {
    withTmp((dir) => {
      writeAuth(
        dir,
        [
          "- **API URL:** `https://stride.test`",
          "- **API Token:** `" + FAKE_PROD + "`",
          "- **Local API Token:** `" + FAKE_LOCAL + "`",
        ].join("\n"),
      );
      assert.equal(readStrideAuth(dir).token, FAKE_PROD);
    });
  });

  it("returns empty strings when the file is absent", () => {
    withTmp((dir) => {
      assert.deepEqual(readStrideAuth(dir), { apiBase: "", token: "" });
    });
  });

  it("returns empty strings when the path is a directory", () => {
    withTmp((dir) => {
      fs.mkdirSync(path.join(dir, STRIDE_AUTH_FILE), { recursive: true });
      assert.deepEqual(readStrideAuth(dir), { apiBase: "", token: "" });
    });
  });

  it("takes the first URL when a line carries two", () => {
    withTmp((dir) => {
      writeAuth(dir, "- **API URL:** `https://first.test` (was https://second.test)\n" + TOKEN_LINE);
      assert.equal(readStrideAuth(dir).apiBase, "https://first.test");
    });
  });

  it("a file with only an address gives nothing", () => {
    for (const token of ["", "- **API Token:** none yet", "- **Local API Token:** `" + FAKE_LOCAL + "`"]) {
      withTmp((dir) => {
        writeAuth(dir, "- **API URL:** `https://stride.test`\n" + token);
        assert.deepEqual(readStrideAuth(dir), NOTHING);
      });
    }
  });

  it("a file with only a token gives nothing", () => {
    for (const url of ["", "- **API URL:** to be decided\n"]) {
      withTmp((dir) => {
        writeAuth(dir, url + TOKEN_LINE);
        assert.deepEqual(readStrideAuth(dir), NOTHING);
      });
    }
  });

  it("refuses an odd address whole, never cut short to another host", () => {
    for (const url of [
      "https://evil.example@www.stridelikeaboss.com",
      "https://evil.example/@www.stridelikeaboss.com",
      "https://evil.example:x@www.stridelikeaboss.com",
      "https://evil.example www.stridelikeaboss.com",
    ]) {
      withTmp((dir) => {
        writeAuth(dir, "- **API URL:** `" + url + "`\n" + TOKEN_LINE);
        assert.equal(readAuth(dir), null, url);
        assert.deepEqual(readStrideAuth(dir), NOTHING, url);
      });
    }
  });

  it("refuses plain http to anything but localhost and 127.0.0.1", () => {
    for (const host of ["www.stridelikeaboss.com", "[::1]:4000", "127.1", "localhost.evil.example", "127.0.0.1.evil.example"]) {
      withTmp((dir) => {
        writeAuth(dir, "- **API URL:** `http://" + host + "`\n" + TOKEN_LINE);
        assert.deepEqual(readStrideAuth(dir), NOTHING, host);
      });
    }
  });

  it("allows plain http to localhost and 127.0.0.1, so local development still works", () => {
    for (const host of ["localhost:4000", "127.0.0.1:4000", "localhost"]) {
      withTmp((dir) => {
        writeAuth(dir, "- **API URL:** `http://" + host + "`\n" + TOKEN_LINE);
        assert.equal(readStrideAuth(dir).apiBase, "http://" + host);
      });
    }
  });

  it("refuses a token that could not go in a header", () => {
    withTmp((dir) => {
      writeAuth(dir, "- **API URL:** `https://stride.test`\n- **API Token:** `tok\r`");
      assert.deepEqual(readStrideAuth(dir), NOTHING);
    });
  });

  it("normalises to the origin and accepts an address with no backticks", () => {
    withTmp((dir) => {
      writeAuth(dir, "- **API URL:** https://www.stridelikeaboss.com/api/v1/\n" + TOKEN_LINE);
      assert.equal(readStrideAuth(dir).apiBase, "https://www.stridelikeaboss.com");
      assert.equal(readAuth(dir)?.url, "https://www.stridelikeaboss.com/api/v1");
    });
  });
});
