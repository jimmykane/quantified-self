import { environment } from './environment';

export const isAndroidBeta = 'androidBeta' in environment && environment.androidBeta === true;
