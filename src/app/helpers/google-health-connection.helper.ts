/** The pilot uses the same visibility and guidance across web connection and import history views. */
export function googleHealthConnectionUnavailableMessage(uid: string | null | undefined, webAuthorizationAvailable: boolean): string | null {
    if (uid !== 'xcsAolLDDTWTgtRN9eYF3lW2YKL2') return 'Google Health linking and reconnection are currently limited to the pilot.';

    return webAuthorizationAvailable ? null : 'Manage Google Health authorization in the QS web app.';
}
