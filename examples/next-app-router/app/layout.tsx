import ClientMockingDevTools from './Provider';

import './globals.css';

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // `next dev` runs instrumentation.ts once, when the server starts. A handler
  // file edited after that reaches the browser but not the server render, so
  // the two would answer differently. Installing again here, where the edited
  // module is evaluated, takes the edited handlers in; with nothing edited the
  // call returns at once. Imported inside the check, so a production build does
  // not carry the mock modules because of this line.
  if (process.env.NODE_ENV === 'development') {
    const { installMocking } = await import('@/mocks/server');
    await installMocking();
  }

  return (
    <html lang="en">
      <body>
        <ClientMockingDevTools>{children}</ClientMockingDevTools>
      </body>
    </html>
  );
}
