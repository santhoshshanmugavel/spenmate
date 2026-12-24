/**
 * Web-layer access to the one configured public base URL.
 * The value and its validation live in @spencare/domain-application so
 * server routes and notification composition cannot drift apart.
 */
export { appBaseUrl } from "@spencare/domain-application";
