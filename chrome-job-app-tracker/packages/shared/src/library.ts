export interface LibraryBullet {
  id: string;
  text: string;
  /** Kept for saved resumes, never offered for new ones. */
  retired?: boolean;
}

export interface LibraryProject {
  /** Omitted from new choices only. */
  excluded?: boolean;
  id: string;
  name: string;
  /** As printed beside the name, such as "Python, FastAPI". */
  stack?: string;
  context?: string;
  /** Approved opening bullet to use if the model omits an overview. */
  overview?: string;
  /** First ID opens the project. The others have priority when selected. */
  impactOrder?: string[];
  bullets: LibraryBullet[];
}
