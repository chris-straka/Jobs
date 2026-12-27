export interface LibraryBullet {
  id: string;
  text: string;
}

export interface LibraryProject {
  id: string;
  name: string;
  /** As printed beside the name, such as "Python, FastAPI". */
  stack?: string;
  context?: string;
  bullets: LibraryBullet[];
}
