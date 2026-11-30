import { Lab } from './lab';

/** Whether this web service is the demo copy with the Lab switched on. The setting is read on
 * the server for every page, so it is set only on the demo web service (`BT_DEMO_LAB=on`) and
 * needs no rebuild; anywhere it is absent the Lab draws nothing and its code never loads. */
export function demoLabOn(environment: Record<string, string | undefined> = process.env): boolean {
  return environment.BT_DEMO_LAB === 'on';
}

/** The class-demo Lab, on the demo copy only. */
export function DemoLab() {
  return demoLabOn() ? <Lab/> : null;
}
