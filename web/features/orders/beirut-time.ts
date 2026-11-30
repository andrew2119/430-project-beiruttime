const beirut=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Beirut',numberingSystem:'latn',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
/** The date and 24-hour time a Beirut clock shows at this instant. */
export function beirutClock(instant:number) {
  const parts=Object.fromEntries(beirut.formatToParts(instant).map(part=>[part.type,part.value]));
  return {date:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`};
}
/** Every instant at which a Beirut clock shows this date and time, earliest first: none when
 * the clock skips it, two when the clocks go back over it. Beirut is two or three hours ahead of UTC. */
export function beirutInstants(date:string,time:string):string[] {
  const wall=Date.parse(`${date}T${time}:00Z`);
  if(Number.isNaN(wall))return [];
  return [3,2].flatMap(hours=>{
    const instant=wall-hours*3_600_000,shown=beirutClock(instant);
    return shown.date===date&&shown.time===time?[new Date(instant).toISOString()]:[];
  });
}
