import { describe, expect, it } from "vite-plus/test";

import { unseenFinishTimeSpeech } from "./speech";

describe("unseenFinishTimeSpeech", () => {
  it("keeps the time for an unseen finish and names the unread dot after it", () => {
    expect(unseenFinishTimeSpeech("5m", true)).toBe("5m, Finished, not seen yet");
  });

  it("is only the time once the finish has been seen", () => {
    expect(unseenFinishTimeSpeech("5m", false)).toBe("5m");
  });
});
