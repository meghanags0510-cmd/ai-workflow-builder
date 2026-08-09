import { useState } from 'react';
import { Provider as UrqlProvider } from 'urql';
import { NhostProvider } from '@nhost/react';
import { nhost, makeUrqlClient } from '../lib/nhost';
import '../styles/globals.css';

export default function App({ Component, pageProps }) {
  const [client] = useState(() => makeUrqlClient());
  return (
    <NhostProvider nhost={nhost}>
      <UrqlProvider value={client}>
        <Component {...pageProps} />
      </UrqlProvider>
    </NhostProvider>
  );
}
