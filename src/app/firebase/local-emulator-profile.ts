export const mobilePocProject = 'demo-qs-mobile';
declare const QS_PILOT_EMULATOR: boolean | undefined;

export const mobilePocPorts = {
  auth: 19099,
  firestore: typeof QS_PILOT_EMULATOR !== 'undefined' && QS_PILOT_EMULATOR ? 28081 : 18081,
  storage: 19199,
  functions: 15001,
};

export function isolatedEmulatorsFor(projectId: string | undefined) {
  if (projectId === 'demo-stripe-billing') {
    return { auth: 9191, firestore: 8181, storage: 9291, functions: 5101 };
  }

  if (projectId === mobilePocProject) {
    return mobilePocPorts;
  }

  return null;
}
