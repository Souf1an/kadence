// The customer screens' low-end rule (thresholds approved by the owner, Dec 6): device memory 2 GB or
// less, 4 CPU threads or fewer, or Save-Data. Client-safe module.
export const GLASS_KEY = "kadence-glass";

type Device = { deviceMemory?: number; hardwareConcurrency?: number; connection?: { saveData?: boolean } };

export function looksLowEnd(device: object): boolean {
  const d = device as Device;
  return (
    (typeof d.deviceMemory === "number" && d.deviceMemory <= 2) ||
    (typeof d.hardwareConcurrency === "number" && d.hardwareConcurrency <= 4) ||
    d.connection?.saveData === true
  );
}

// Frame gaps of the first scroll: more than a quarter above 32 ms means the blur costs too much.
export function probeFailed(gaps: number[]): boolean {
  return gaps.length > 0 && gaps.filter((g) => g > 32).length > gaps.length / 4;
}

// Same rule before first paint (scripts/test-theme.ts checks it matches looksLowEnd()).
export const GLASS_INIT_SCRIPT =
  `(function(){try{var n=navigator,c=n.connection,s=null;try{s=sessionStorage.getItem("${GLASS_KEY}")}catch(e){}` +
  `if(s==="off"||n.deviceMemory<=2||n.hardwareConcurrency<=4||(c&&c.saveData===true))document.documentElement.setAttribute("data-glass","off")}catch(e){}})();`;
