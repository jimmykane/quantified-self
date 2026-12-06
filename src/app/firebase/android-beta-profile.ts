import { environment } from '../../environments/environment';

export const isAndroidBeta = 'androidBeta' in environment && environment.androidBeta === true;
