import { createContext, useContext, useSyncExternalStore } from 'react';
import type { AppController } from './controller';

export const AppContext = createContext<AppController | null>(null);

/** The app's state; the component renders again after every change of the room, the connection or the route. */
export function useApp(): AppController {
  const app = useContext(AppContext);
  if (!app) throw new Error('AppContext is missing');
  useSyncExternalStore(app.subscribe, app.getVersion);
  return app;
}
