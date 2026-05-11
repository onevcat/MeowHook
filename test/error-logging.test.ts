import { describe, expect, test } from "vitest";
import { formatLogError } from "../src/core/error-format.js";

describe("formatLogError", () => {
  test("keeps the original error and adds String(error) for logs", () => {
    const error = new Error("argue exploded");

    expect(formatLogError(error)).toMatchObject({
      error,
      err: error,
      errorString: "Error: argue exploded",
    });
  });

  test("formats non-Error throwables", () => {
    expect(formatLogError("plain failure")).toEqual({
      error: "plain failure",
      errorString: "plain failure",
    });
  });
});
