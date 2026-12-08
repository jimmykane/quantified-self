import { mapboxAccessToken } from './mapbox-token';

export const environment = {
  appVersion: 'android-demo',
  supportEmail: 'support@quantified-self.io',
  appUrl: 'https://localhost',
  production: false,
  beta: false,
  localhost: true,
  forceAnalyticsCollection: false,
  useAuthEmulator: true,
  useFunctionsEmulator: true,
  firebase: {
    apiKey: 'demo-key',
    authDomain: 'localhost',
    databaseURL: 'http://localhost:9000',
    projectId: 'demo-qs-mobile',
    storageBucket: 'demo-qs-mobile.appspot.com',
    messagingSenderId: '123456789',
    appId: '1:123456789:web:android-poc',
    measurementId: '',
    recaptchaSiteKey: '',
  },
  googleMapsMapId: '',
  mapboxAccessToken,
};
