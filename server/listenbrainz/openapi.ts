import docs from "../../shared/i18n/en/openapi";
import {
  array,
  boolean,
  integer,
  json,
  jsonBody,
  listenBrainzAuth,
  nullable,
  object,
  query,
  text,
  type ApiEndpoint,
  type Schema,
} from "../openapi";

const number = { type: "number" };
const uuid = { type: "string", format: "uuid" };
const timestamp = { ...integer, minimum: 0 };
const payload = (schema: Schema) => object({ payload: schema });
const ok = object({ status: { ...text, const: "ok" } });
const rateHeaders = {
  "X-RateLimit-Limit": { schema: integer },
  "X-RateLimit-Remaining": { schema: integer },
  "X-RateLimit-Reset-In": { schema: integer },
  "X-RateLimit-Reset": { schema: integer },
};
const error = object({ code: integer, error: text });
const optionalAuth = [{}, ...listenBrainzAuth];
type Options = Pick<ApiEndpoint["operation"], "parameters" | "requestBody" | "security"> & { empty?: boolean };

function endpoint(
  method: ApiEndpoint["method"],
  path: string,
  summary: string,
  schema: Schema,
  { empty, ...options }: Options = {}
): ApiEndpoint {
  return {
    method,
    path: `/1${path}`,
    operation: {
      tags: [docs.listenBrainz],
      summary,
      ...options,
      responses: {
        200: { ...json(schema), headers: rateHeaders },
        ...(empty && { 204: { description: docs.noContent, headers: rateHeaders } }),
        429: { ...json(error, docs.rateLimit), headers: rateHeaders },
        default: { ...json(error, docs.error), headers: rateHeaders },
      },
    },
  };
}

export const listenType = { ...text, enum: ["single", "import", "playing_now"] };
export const importService = { ...text, pattern: "^[a-z0-9_-]{1,20}$", default: "lastfm" };
export const feedbackScore = { ...integer, enum: [-1, 0, 1] };
export const feedbackWriteScore = { ...integer, enum: [0, 1] };
export const pagingLimits = {
  listens: { defaultCount: 25, maxCount: 1000 },
  feedback: { defaultCount: 100, maxCount: 100 },
  follows: { defaultCount: 1000, maxCount: 1000 },
  stats: { defaultCount: 25, maxCount: 100 },
};
export const statsRange = {
  ...text,
  enum: ["this_week", "this_month", "this_year", "week", "month", "quarter", "half_yearly", "year", "all_time"],
  default: "all_time",
} as const;
const count = ({ defaultCount, maxCount }: { defaultCount: number; maxCount: number }) =>
  query("count", {
    ...integer,
    minimum: 0,
    default: defaultCount,
    description: docs.lbCountLimit.replace("{max}", String(maxCount)),
  });
const offset = query("offset", { ...integer, minimum: 0, default: 0 });
const range = query("range", statsRange);
const feedbackPage = [count(pagingLimits.feedback), offset, query("score", feedbackScore)];
const followsPage = [count(pagingLimits.follows), offset];
const statsPage = [count(pagingLimits.stats), offset, range];

const trackNames = {
  artist_name: text,
  track_name: text,
  release_name: text,
};
const trackMetadata = object(
  {
    ...trackNames,
    additional_info: object(
      {
        recording_msid: uuid,
        duration_ms: integer,
        artist_mbids: array(uuid),
        release_group_mbid: uuid,
        recording_mbid: uuid,
      },
      ["recording_msid"]
    ),
  },
  ["artist_name", "track_name", "additional_info"]
);
const submittedTrack = object(
  {
    ...trackNames,
    additional_info: object(
      {
        artist_names: array(text),
        artist_mbids: array(uuid),
        recording_mbid: uuid,
        duration: integer,
        duration_ms: integer,
        submission_client: text,
        media_player: text,
      },
      []
    ),
  },
  ["artist_name", "track_name"]
);
export const singleListenCount = 1;
export const submittedListens = {
  ...array(
    object({ listened_at: { ...timestamp, description: docs.lbListenedAt }, track_metadata: submittedTrack }, [
      "track_metadata",
    ])
  ),
  minItems: 1,
  maxItems: 1000,
  description: docs.lbSubmitPayload,
};
const submittedListenBody = {
  ...object({ listen_type: listenType, payload: submittedListens }),
  allOf: [
    {
      if: { properties: { listen_type: { const: "import" } } },
      else: { properties: { payload: { maxItems: singleListenCount } } },
    },
    {
      if: { properties: { listen_type: { const: "playing_now" } } },
      then: { properties: { payload: { items: { not: { required: ["listened_at"] } } } } },
      else: { properties: { payload: { items: { required: ["listened_at"] } } } },
    },
  ],
};
const listen = object({
  inserted_at: integer,
  listened_at: integer,
  recording_msid: uuid,
  user_name: text,
  track_metadata: trackMetadata,
});
const similarity = object({ user_name: text, similarity: number });
const recordingIds = { recording_msid: uuid, recording_mbid: uuid };
const feedbackFields = {
  created: nullable(integer),
  recording_msid: nullable(uuid),
  recording_mbid: nullable(uuid),
  score: integer,
  user_id: text,
};
const feedback = object({ ...feedbackFields, track_metadata: trackMetadata }, Object.keys(feedbackFields));
const feedbackResults = object({ feedback: array(feedback), count: integer, total_count: integer, offset: integer });
const feedbackForRecordings = object({ feedback: array(object(feedbackFields)) });
export const maxFeedbackRecordings = 100;
const idList = { ...array(uuid), maxItems: maxFeedbackRecordings };
const recordingQueries = ["recordings", "recording_msids", "recording_mbids"].map((name) => ({
  ...query(name, idList),
  explode: false,
}));
const findByName = { artist_name: text, recording_name: text };
export const recordingLookups = { ...array(object(findByName)), maxItems: 100 };
const foundRecording = {
  artist_credit_name: text,
  artist_mbids: array(uuid),
  recording_mbid: uuid,
  recording_name: text,
};
const statFields = { range: statsRange, from_ts: integer, to_ts: integer, last_updated: integer };

export const listenBrainzEndpoints = {
  validateToken: endpoint(
    "GET",
    "/validate-token",
    docs.lbValidateToken,
    object({ code: integer, message: text, valid: boolean, user_name: text }, ["code", "message", "valid"]),
    { security: listenBrainzAuth }
  ),
  submitListens: endpoint("POST", "/submit-listens", docs.lbSubmit, ok, {
    requestBody: jsonBody(submittedListenBody),
    security: listenBrainzAuth,
  }),
  deleteListen: endpoint("POST", "/delete-listen", docs.lbDelete, ok, {
    requestBody: jsonBody(object({ listened_at: timestamp, recording_msid: uuid })),
    security: listenBrainzAuth,
  }),
  listens: endpoint(
    "GET",
    "/user/:name/listens",
    docs.lbListens,
    payload(
      object({
        count: integer,
        latest_listen_ts: integer,
        oldest_listen_ts: integer,
        listens: array(listen),
        user_id: text,
      })
    ),
    {
      parameters: [count(pagingLimits.listens), query("min_ts", timestamp), query("max_ts", timestamp)],
      security: optionalAuth,
    }
  ),
  listenCount: endpoint("GET", "/user/:name/listen-count", docs.lbCount, payload(object({ count: integer })), {
    security: optionalAuth,
  }),
  playingNow: endpoint(
    "GET",
    "/user/:name/playing-now",
    docs.lbPlaying,
    payload(
      object({
        count: integer,
        listens: array(object({ playing_now: boolean, track_metadata: trackMetadata })),
        playing_now: boolean,
        user_id: text,
      })
    ),
    { security: optionalAuth }
  ),
  latestImport: endpoint(
    "GET",
    "/latest-import",
    docs.lbGetImport,
    object({ musicbrainz_id: text, latest_import: integer }),
    { parameters: [query("user_name", text, true), query("service", importService)] }
  ),
  setLatestImport: endpoint("POST", "/latest-import", docs.lbSetImport, ok, {
    requestBody: jsonBody(object({ ts: timestamp, service: importService }, ["ts"])),
    security: listenBrainzAuth,
  }),
  searchUsers: endpoint("GET", "/search/users", docs.lbSearch, object({ users: array(object({ user_name: text })) }), {
    parameters: [query("search_term", { ...text, minLength: 1 }, true)],
  }),
  services: endpoint(
    "GET",
    "/user/:name/services",
    docs.lbServices,
    object({ user_name: text, services: array(text) }),
    { security: listenBrainzAuth }
  ),
  similarUsers: endpoint("GET", "/user/:name/similar-users", docs.lbSimilarUsers, payload(array(similarity)), {
    security: optionalAuth,
    empty: true,
  }),
  similarTo: endpoint("GET", "/user/:name/similar-to/:other", docs.lbSimilarity, payload(similarity), {
    security: optionalAuth,
    empty: true,
  }),
  followers: endpoint(
    "GET",
    "/user/:name/followers",
    docs.lbFollowers,
    object({ followers: array(text), user: text }),
    {
      parameters: followsPage,
    }
  ),
  following: endpoint(
    "GET",
    "/user/:name/following",
    docs.lbFollowing,
    object({ following: array(text), user: text }),
    {
      parameters: followsPage,
    }
  ),
  follow: endpoint("POST", "/user/:name/follow", docs.lbFollow, ok, { security: listenBrainzAuth }),
  unfollow: endpoint("POST", "/user/:name/unfollow", docs.lbUnfollow, ok, { security: listenBrainzAuth }),
  setFeedback: endpoint("POST", "/feedback/recording-feedback", docs.lbSetFeedback, ok, {
    requestBody: jsonBody({
      ...object({ ...recordingIds, score: feedbackWriteScore }, ["score"]),
      anyOf: [{ required: ["recording_msid"] }, { required: ["recording_mbid"] }],
    }),
    security: listenBrainzAuth,
  }),
  userFeedback: endpoint("GET", "/feedback/user/:name/get-feedback", docs.lbUserFeedback, feedbackResults, {
    parameters: [...feedbackPage, query("metadata", boolean)],
    security: optionalAuth,
  }),
  getFeedbackForRecordings: endpoint(
    "GET",
    "/feedback/user/:name/get-feedback-for-recordings",
    docs.lbForRecordings,
    feedbackForRecordings,
    {
      parameters: recordingQueries,
      security: optionalAuth,
    }
  ),
  postFeedbackForRecordings: endpoint(
    "POST",
    "/feedback/user/:name/get-feedback-for-recordings",
    docs.lbForRecordings,
    feedbackForRecordings,
    { requestBody: jsonBody(object({ recording_msids: idList, recording_mbids: idList }, [])), security: optionalAuth }
  ),
  feedbackByMsid: endpoint("GET", "/feedback/recording/:msid/get-feedback", docs.lbForRecording, feedbackResults, {
    parameters: feedbackPage,
  }),
  feedbackByMbid: endpoint("GET", "/feedback/recording/:mbid/get-feedback-mbid", docs.lbForRecording, feedbackResults, {
    parameters: feedbackPage,
  }),
  lookup: endpoint("GET", "/metadata/lookup", docs.lbLookup, object(foundRecording, []), {
    parameters: [query("artist_name", text, true), query("recording_name", text, true)],
  }),
  lookupBatch: endpoint(
    "POST",
    "/metadata/lookup",
    docs.lbLookupBatch,
    array(object({ index: integer, ...foundRecording }, ["index"])),
    {
      requestBody: jsonBody(object({ recordings: recordingLookups })),
    }
  ),
  activity: endpoint(
    "GET",
    "/stats/user/:name/listening-activity",
    docs.lbActivity,
    payload(
      object({
        listening_activity: array(
          object({ from_ts: integer, to_ts: integer, time_range: text, listen_count: integer })
        ),
        ...statFields,
        user_id: text,
      })
    ),
    { parameters: [range], security: optionalAuth, empty: true }
  ),
  dailyActivity: endpoint(
    "GET",
    "/stats/user/:name/daily-activity",
    docs.lbDaily,
    payload(
      object({
        daily_activity: {
          type: "object",
          additionalProperties: array(object({ hour: integer, listen_count: integer })),
        },
        ...statFields,
        user_id: text,
      })
    ),
    { parameters: [range], security: optionalAuth, empty: true }
  ),
  artistListeners: listenerEndpoint("artist"),
  releaseGroupListeners: listenerEndpoint("release-group"),
};

function listenerEndpoint(kind: "artist" | "release-group") {
  const entity = kind === "artist" ? "artist" : "release_group";
  return endpoint(
    "GET",
    `/stats/${kind}/:mbid/listeners`,
    docs.lbListeners,
    payload(
      object({
        [`${entity}_mbid`]: uuid,
        [`${entity}_name`]: text,
        listeners: array(object({ user_name: text, listen_count: integer })),
        total_listen_count: integer,
        total_user_count: integer,
        ...statFields,
      })
    ),
    { parameters: [count(pagingLimits.stats), range], empty: true }
  );
}

export const statsKinds = {
  artists: {
    list: "artists",
    total: "total_artist_count",
    item: object({ artist_mbid: nullable(uuid), artist_mbids: array(uuid), artist_name: text, listen_count: integer }),
  },
  releases: {
    list: "releases",
    total: "total_release_count",
    item: object({
      artist_mbids: array(uuid),
      artist_name: text,
      listen_count: integer,
      release_mbid: nullable(uuid),
      release_name: text,
    }),
  },
  "release-groups": {
    list: "release_groups",
    total: "total_release_group_count",
    item: object({
      artist_mbids: array(uuid),
      artist_name: text,
      listen_count: integer,
      release_group_mbid: nullable(uuid),
      release_group_name: text,
    }),
  },
  recordings: {
    list: "recordings",
    total: "total_recording_count",
    item: object({
      artist_mbids: array(uuid),
      artist_name: text,
      listen_count: integer,
      recording_mbid: nullable(uuid),
      recording_msid: uuid,
      release_mbid: nullable(uuid),
      release_name: nullable(text),
      track_name: text,
    }),
  },
} as const;
export type StatKind = keyof typeof statsKinds;

export function statsEndpoints(kind: StatKind) {
  const { list, total, item } = statsKinds[kind];
  const fields = { [list]: array(item), [total]: integer, count: integer, offset: integer, ...statFields };
  return {
    user: endpoint(
      "GET",
      `/stats/user/:name/${kind}`,
      docs.lbUserStats,
      payload(object({ ...fields, user_id: text })),
      {
        parameters: statsPage,
        security: optionalAuth,
        empty: true,
      }
    ),
    sitewide: endpoint("GET", `/stats/sitewide/${kind}`, docs.lbSiteStats, payload(object(fields)), {
      parameters: statsPage,
      empty: true,
    }),
  };
}
