process.env.TS_NODE_COMPILER_OPTIONS = JSON.stringify({ module: "CommonJS", moduleResolution: "Node" });
require("ts-node/register/transpile-only");

const assert = require("node:assert/strict");
const Module = require("node:module");
const originalLoad = Module._load;
let ready = false;
const calls = [];
const navigation = { isReady: () => ready, navigate: (...args) => calls.push(args) };

Module._load = function loadNavigationTest(request, parent, isMain) {
  if (request === "@react-navigation/native") return { createNavigationContainerRef: () => navigation };
  return originalLoad.call(this, request, parent, isMain);
};

try {
  const { navigateFromNotification, flushPendingNotificationNavigation } = require("../src/navigation/navigationRef.ts");
  assert.equal(navigateFromNotification("Invoices", { invoiceId: "invoice-1" }), false);
  ready = true;
  assert.equal(flushPendingNotificationNavigation(), true);
  assert.deepEqual(calls.pop(), ["Finance", { invoiceId: "invoice-1" }]);
  assert.equal(flushPendingNotificationNavigation(), false);
  navigateFromNotification("Catalog");
  assert.deepEqual(calls.pop(), ["Main", { screen: "Catalog" }]);
  navigateFromNotification("UnknownDestination");
  assert.equal(calls.pop()[0], "Notifications");
  console.log("Notification navigation smoke tests passed.");
} finally {
  Module._load = originalLoad;
}
