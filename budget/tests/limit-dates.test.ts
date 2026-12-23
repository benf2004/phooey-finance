import { describe, expect, it } from "vitest";
import { deadlineError } from "../src/client/PlanEditor";

describe("Reach a balance by date", () => {
  const start = "2028-02-01";
  it("prompts for a missing or cleared deadline without exposing validation internals", () => {
    expect(deadlineError("", start)).toBe("Choose a deadline.");
    expect(deadlineError("2028-02-30", start)).toBe("Enter a valid deadline.");
    expect(deadlineError("2028-01-31", start)).toContain("on or after");
  });
  it("accepts a period boundary and real leap days", () => {
    expect(deadlineError(start, start)).toBeUndefined();
    expect(deadlineError("2028-02-29", start)).toBeUndefined();
    expect(deadlineError("2029-02-29", start)).toBe("Enter a valid deadline.");
  });
});
