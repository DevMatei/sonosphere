import { scrobbleMany, setNowPlaying } from "../listening/service";
import { saveRecordingMbids } from "./repo";
import type { SubmissionStore } from "./submissions";

export const submissionStore: SubmissionStore = {
  setNowPlaying,
  scrobbleMany,
  saveRecordingMbids,
};
