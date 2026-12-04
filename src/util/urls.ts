export function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * `allowed` holds exact hosts ("www.example.com") or wildcards ("*.example.com").
 * A wildcard matches subdomains only, not the bare domain.
 */
export function hostAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return allowed.some((entry) => {
    const e = entry.toLowerCase().trim();
    if (e.startsWith('*.')) {
      const suffix = e.slice(1); // ".example.com"
      return h.endsWith(suffix) && h.length > suffix.length;
    }
    return h === e;
  });
}

/** True for an http(s) URL on an allowed host, with no username or password in it. */
export function urlAllowed(
  value: string,
  allowed: readonly string[],
  opts: { requireHttps: boolean },
): boolean {
  const url = parseHttpUrl(value);
  if (!url) return false;
  if (opts.requireHttps && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  return hostAllowed(url.hostname, allowed);
}

export interface Utm {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
}

export function withUtm(value: string, utm: Utm): string {
  const url = new URL(value);
  url.searchParams.set('utm_source', utm.source);
  url.searchParams.set('utm_medium', utm.medium);
  url.searchParams.set('utm_campaign', utm.campaign);
  if (utm.content) url.searchParams.set('utm_content', utm.content);
  return url.toString();
}

const SNS_TOPIC_ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):sns:([a-z]{2}(?:-[a-z]+)+-\d+):\d{12}:[A-Za-z0-9_-]{1,256}$/;

/**
 * The one host that signs and confirms the messages of an SNS topic: SNS in the topic's own region
 * (sns.<region>.amazonaws.com, or .amazonaws.com.cn for China). Null when it is not an SNS topic ARN.
 */
export function snsHostOf(topicArn: string): string | null {
  const m = SNS_TOPIC_ARN_RE.exec(topicArn);
  if (!m) return null;
  return `sns.${m[2] ?? ''}.amazonaws.com${m[1] === 'aws-cn' ? '.cn' : ''}`;
}
