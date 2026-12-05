import { environment as beta } from './environment.beta';
import { mapboxAccessToken } from './mapbox-token';

export const environment = {
  ...beta,
  androidBeta: true,
  appUrl: 'https://localhost',
  mapboxAccessToken,
};
