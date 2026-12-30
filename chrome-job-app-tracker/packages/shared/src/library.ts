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
  /** Approved bullet that explains what this project does. */
  overview?: string;
  bullets: LibraryBullet[];
}
