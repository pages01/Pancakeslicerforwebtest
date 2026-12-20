export type BuiltInSampleVariant = {
  file: string;
  label: string;
  slope?: number;
};

export type BuiltInSample = {
  id: string;
  label: string;
  preview: string;
  description: string;
  variants: BuiltInSampleVariant[];
};

const relief = (
  id: string,
  label: string,
  fileStem: string,
  slopes: number[],
  preview: string,
  description: string
): BuiltInSample => ({
  id, label, preview, description,
  variants: slopes.map((slope) => ({
    slope,
    label: `${slope}° top slope`,
    file: `${fileStem}${slope === 10 ? "" : `-${slope}`}.drc`
  }))
});

/** The same built-in sample set and slope variants shipped by desktop PancakeSlicer. */
export const BUILT_IN_SAMPLES: BuiltInSample[] = [
  {
    id: "benchy",
    label: "Benchy",
    preview: "benchy.webp",
    description: "Classic 3D-printing benchmark",
    variants: [{ label: "Standard model", file: "benchy.drc" }]
  },
  relief("waves", "Waves", "serpentine_waves", [10, 15, 27, 43, 47], "serpentine_waves.webp", "Flowing wave surfaces"),
  relief("pyramids", "Pyramids", "four_pyramids", [10, 15, 27, 43], "four_pyramids.webp", "Four peaked curved tops"),
  relief("ridges", "Ridges", "chevron_ridges", [10, 15, 27, 43], "chevron_ridges.webp", "Repeating chevron ridges"),
  relief("ripples", "Ripples", "ripple_cylinder", [10, 15, 27, 43], "ripple_cylinder.webp", "Radial ripple surface"),
  relief("cylinder", "Cylinder", "wavy_cylinder", [10, 15, 20, 27, 43], "wavy_cylinder.webp", "Wavy cylindrical wall")
];

export const sampleAssetUrl = (file: string) => `${import.meta.env.BASE_URL}samples/${file}`;
