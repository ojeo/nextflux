import test from "node:test";
import assert from "node:assert/strict";
import { joinAppBase } from "../../src/lib/appBase.js";

test("app base joins paths for root and sub-path deployments", () => {
  assert.equal(joinAppBase("/", "/"), "/");
  assert.equal(joinAppBase("/", "/login"), "/login");
  assert.equal(joinAppBase("/nextflux/", "/"), "/nextflux/");
  assert.equal(joinAppBase("/nextflux/", "/login"), "/nextflux/login");
  assert.equal(joinAppBase("/nextflux", "login"), "/nextflux/login");
});
