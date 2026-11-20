import {createConnection} from 'node:net';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

export function lifecycle(runDir, journey, scenario, phase, operationId) {
  const command = {schema_version:1,journey,case:scenario,phase,operation_id:operationId};
  return new Promise((resolve,reject)=>{
    const socket = createConnection(join(runDir,'e06-control.sock'));
    let bytes = Buffer.alloc(0);
    const fail = () => {socket.destroy(); reject(Error('fault-control-unavailable'));};
    socket.setTimeout(5000,fail);
    socket.on('error',fail);
    socket.on('end',fail);
    socket.on('connect',()=>socket.write(JSON.stringify(command)+'\n'));
    socket.on('data',chunk=>{
      bytes = Buffer.concat([bytes,chunk]);
      if (bytes.length>16384) return fail();
      const end = bytes.indexOf(10);
      if (end<0) return;
      const expected = {...command,acknowledged:true};
      if (phase==='restart') expected.interruption = {operation_id:operationId,acknowledged:true,response_delivered:false};
      try {
        if (!isDeepStrictEqual(JSON.parse(bytes.subarray(0,end)),expected)) return fail();
        socket.destroy();
        resolve();
      } catch { fail(); }
    });
  });
}
