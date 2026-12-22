import { pathToFileURL } from "node:url";
import { rootScript } from "@/lib/career-fetch";

export type ResumeSource = { name: string; content: string };
export type Experience = {
  section: "experiences" | "projects";
  label: string;
  source: string;
  line: number;
  resumeLine: number;
  factLines: number[];
  sourceNote?: string;
  facts: string[];
  skills: string[];
  duplicate: boolean;
};
export type Preview = { current: Experience[]; proposals: { name: string; entries: Experience[] }[] };
type Evidence = {
  matches: { skill: string; label: string; line: number; quote: string }[];
  missing: string[];
  total: number;
};

export async function experienceCore(): Promise<{
  experiencePreview(resume: string, files: ResumeSource[]): Preview;
  reportEvidence(resume: string, report: string): Evidence | null;
}> {
  return import(/* webpackIgnore: true */ pathToFileURL(rootScript("lib/master-experiences")).href);
}
