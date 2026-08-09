import { NhostClient } from '@nhost/nhost-js';
import { createClient, subscriptionExchange, cacheExchange, fetchExchange } from '@urql/core';
import { createClient as createWSClient } from 'graphql-ws';

export const nhost = new NhostClient({
  subdomain: process.env.NEXT_PUBLIC_NHOST_SUBDOMAIN,
  region: process.env.NEXT_PUBLIC_NHOST_REGION,
});

// urql client wired for queries/mutations (HTTP) and subscriptions (WS),
// automatically attaching the current nhost auth token so Hasura sees the
// right X-Hasura-User-Id / role session variables.
export function makeUrqlClient() {
  const wsClient = createWSClient({
    url: process.env.NEXT_PUBLIC_HASURA_WS_URL,
    connectionParams: () => {
      const token = nhost.auth.getAccessToken();
      return { headers: token ? { Authorization: `Bearer ${token}` } : {} };
    },
  });

  return createClient({
    url: process.env.NEXT_PUBLIC_HASURA_GRAPHQL_URL,
    exchanges: [
      cacheExchange,
      fetchExchange,
      subscriptionExchange({
        forwardSubscription: (request) => ({
          subscribe: (sink) => ({
            unsubscribe: wsClient.subscribe(request, sink),
          }),
        }),
      }),
    ],
    fetchOptions: () => {
      const token = nhost.auth.getAccessToken();
      return { headers: token ? { Authorization: `Bearer ${token}` } : {} };
    },
  });
}
