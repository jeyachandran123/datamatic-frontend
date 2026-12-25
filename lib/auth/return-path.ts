/**
 * Local pages a sign-in may return to: Today and its three URL keys, (DM-05) Setup and its
 * step, and (DM-05A) Workflow health with its list and open message, nothing else. One rule for the sign-in page and the route handlers; the API applies the
 * same rule again (`identity/sessions.py`), so a value that slips past here is still refused.
 */
export const RETURN_PATH = /^\/today(?:\?(?:outlet|owner|evidence)=[A-Za-z0-9:_%.-]{1,120}(?:&(?:outlet|owner|evidence)=[A-Za-z0-9:_%.-]{1,120}){0,2})?$|^\/setup(?:\?step=(?:organisation|people|mappings|connections|review))?$|^\/connections\/workflow-health(?:\?(?:show=(?:attention|waiting|sent|all)(?:&job=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?|job=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/;

export const DEFAULT_RETURN_PATH = "/today";

export function safeReturnPath(candidate: unknown): string {
  return typeof candidate === "string" && RETURN_PATH.test(candidate) ? candidate : DEFAULT_RETURN_PATH;
}
