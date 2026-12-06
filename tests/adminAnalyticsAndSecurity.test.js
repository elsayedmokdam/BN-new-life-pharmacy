import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UpgradeRequestStatusEnum } from "../src/common/enum/index.js";
import { computeConversionAndSla } from "../src/modules/dashboard/adminAnalytics.service.js";
import { requestIdMiddleware } from "../src/middleware/requestId.middleware.js";

describe("Phase F & G — Admin Analytics & Security/Observability", () => {
  it("computes upgrade conversion funnel and support SLA averages accurately", () => {
    const res = computeConversionAndSla({
      upgradeSummary: {
        [UpgradeRequestStatusEnum.PENDING]: 2,
        [UpgradeRequestStatusEnum.CONTACTED]: 1,
        [UpgradeRequestStatusEnum.NEGOTIATING]: 1,
        [UpgradeRequestStatusEnum.COMPLETED]: 4,
        [UpgradeRequestStatusEnum.REJECTED]: 2,
      },
      resolvedTickets: [
        {
          createdAt: "2026-12-01T10:00:00Z",
          firstRespondedAt: "2026-12-01T12:00:00Z",
          resolvedAt: "2026-12-01T16:00:00Z",
        },
        {
          createdAt: "2026-12-02T10:00:00Z",
          firstRespondedAt: "2026-12-02T14:00:00Z",
          resolvedAt: "2026-12-02T22:00:00Z",
        },
      ],
    });

    assert.equal(res.upgradeFunnel.totalRequests, 10);
    assert.equal(res.upgradeFunnel.activeCount, 4);
    assert.equal(res.upgradeFunnel.completedCount, 4);
    assert.equal(res.upgradeFunnel.conversionRatePct, 40);
    assert.equal(res.avgFirstResponseHours, 3);
    assert.equal(res.avgResolutionHours, 9);
  });

  it("attaches valid X-Request-Id and rejects unsafe header injection values", () => {
    const headersSet = {};
    const makeRes = () => ({
      statusCode: 200,
      setHeader: (k, v) => {
        headersSet[k] = v;
      },
      on: () => {},
    });

    // Safe incoming correlation ID is preserved
    const reqSafe = { headers: { "x-request-id": "req-abc12345" } };
    let nextCalled = false;
    requestIdMiddleware(reqSafe, makeRes(), () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(reqSafe.requestId, "req-abc12345");
    assert.equal(headersSet["X-Request-Id"], "req-abc12345");

    // Unsafe / CRLF injection header is replaced with a fresh UUID
    const reqBad = { headers: { "x-request-id": "bad\r\ninjected header" } };
    requestIdMiddleware(reqBad, makeRes(), () => {});
    assert.notEqual(reqBad.requestId, "bad\r\ninjected header");
    assert.match(reqBad.requestId, /^[0-9a-f-]{36}$/i);
  });
});
