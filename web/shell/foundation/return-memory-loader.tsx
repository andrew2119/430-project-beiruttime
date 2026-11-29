'use client';
import dynamic from 'next/dynamic';
import { ReturnRecorder } from './return-recorder';
/** The recorder runs with the shell, so no entry or scroll is missed; the memory that
 *  sets places and marks arrivals is not part of a page's first-frame work. */
const DeferredReturnMemory = dynamic(()=>import('./return-memory').then(module=>module.ReturnMemory),{ssr:false});
export function ReturnMemoryLoader() {return <><ReturnRecorder/><DeferredReturnMemory/></>;}
