-- Use finalized daily GA4 tables. Supply @start_date and @end_date (inclusive DATE)
-- in the property's time zone and @stream (production web stream ID as STRING).
WITH events AS (
  SELECT user_pseudo_id, event_timestamp, event_name,
    (SELECT value.int_value FROM UNNEST(event_params) WHERE key = 'ga_session_id') AS session_id,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'stage') AS stage,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'destination') AS destination,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'status') AS status,
    (SELECT COALESCE(LOWER(value.string_value), CAST(value.int_value AS STRING))
      FROM UNNEST(event_params) WHERE key = 'already_exists') AS already_exists
  FROM `quantified-self-io.analytics_211310222.events_*`
  WHERE _TABLE_SUFFIX BETWEEN FORMAT_DATE('%Y%m%d', @start_date) AND FORMAT_DATE('%Y%m%d', @end_date)
    AND device.web_info.hostname = 'quantified-self.io' AND stream_id = @stream
    AND COALESCE(privacy_info.analytics_storage, 'Unset') != 'No'
    AND user_pseudo_id IS NOT NULL AND user_pseudo_id != ''
    AND event_name IN ('tool_compare_sample', 'tool_compare_sign_in', 'tool_compare_create')
),
opened AS (
  SELECT user_pseudo_id, session_id, MIN(event_timestamp) AS opened_at
  FROM events
  WHERE event_name = 'tool_compare_sample' AND stage = 'open' AND session_id IS NOT NULL
  GROUP BY user_pseudo_id, session_id
),
rendered AS (
  SELECT user_pseudo_id, session_id, MIN(event_timestamp) AS rendered_at
  FROM events JOIN opened USING (user_pseudo_id, session_id)
  WHERE event_name = 'tool_compare_sample' AND stage = 'rendered' AND event_timestamp > opened_at
  GROUP BY user_pseudo_id, session_id
),
sign_in AS (
  SELECT user_pseudo_id, session_id, MIN(event_timestamp) AS clicked_at
  FROM events JOIN rendered USING (user_pseudo_id, session_id)
  WHERE event_name = 'tool_compare_sign_in' AND destination = 'compare' AND event_timestamp > rendered_at
  GROUP BY user_pseudo_id, session_id
),
created AS (
  SELECT DISTINCT user_pseudo_id, session_id
  FROM events JOIN sign_in USING (user_pseudo_id, session_id)
  WHERE event_name = 'tool_compare_create' AND status = 'success'
    AND already_exists IN ('false', '0') AND event_timestamp > clicked_at
)
SELECT (SELECT COUNT(*) FROM opened) AS opened_sessions,
       (SELECT COUNT(*) FROM rendered) AS rendered_sessions,
       (SELECT COUNT(*) FROM sign_in) AS sign_in_click_sessions,
       (SELECT COUNT(*) FROM created) AS new_comparison_sessions;
