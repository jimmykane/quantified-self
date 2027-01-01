const androidStartupTimeoutMs = 20_000;

export async function waitForAndroidStartup(startup: Promise<void>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(Object.assign(new Error('Android startup timed out.'), {
        code: 'android-beta/startup-timeout',
      })), androidStartupTimeoutMs);
    });

    await Promise.race([startup, deadline]);
  } finally {
    clearTimeout(timeout);
  }
}
