// Runs once when the Next.js server starts. The example also mocks its production
// build (`next start`), to show that a build can be verified with mocks. In an app
// you deploy, add `process.env.NODE_ENV !== 'production'` here and in the /mogu route:
// anyone who can reach that route can change what the app receives.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { installMocking } = await import('./mocks/server');
    await installMocking();
  }
}
