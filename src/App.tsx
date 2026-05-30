/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, ChangeEvent, useMemo } from 'react';
import { 
  BookOpen, Library, Upload, Trash2, Search, Moon, Sun, 
  Download, Plus, Minus, Star, LogIn, LogOut, ChevronLeft, ChevronRight, ArrowLeft, ArrowRight, Edit3
} from 'lucide-react';
import { motion, AnimatePresence, Reorder } from 'motion/react';
import { 
  auth, db, signIn, signOut, handleFirestoreError, OperationType 
} from './lib/firebase';
import { 
  collection, onSnapshot, query, writeBatch, doc, serverTimestamp, orderBy, deleteDoc, updateDoc, setDoc, getDoc
} from 'firebase/firestore';
import { onAuthStateChanged, User } from 'firebase/auth';

interface MCQ {
  id: string;
  question: string;
  options: string[];
  correctAnswer: number;
  lectureName: string;
  source?: string;
  indexInLecture: number;
  createdAt?: any;
}

export default function App() {
  const [allQuestions, setAllQuestions] = useState<MCQ[]>([]);
  const [savedLibrary, setSavedLibrary] = useState<MCQ[]>(() => {
    const saved = localStorage.getItem('mySavedLibrary');
    return saved ? JSON.parse(saved) : [];
  });
  const [user, setUser] = useState<User | null>(null);
  const [isLibraryView, setIsLibraryView] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    const saved = localStorage.getItem('theme');
    if (saved) return saved === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>(() => {
    const saved = localStorage.getItem('mySelectedAnswers');
    return saved ? JSON.parse(saved) : {};
  });
  
  const [highlights, setHighlights] = useState<Record<string, {start: number, end: number}[]>>(() => {
    const saved = localStorage.getItem('myHighlightsV2');
    return saved ? JSON.parse(saved) : {};
  });

  useEffect(() => {
    localStorage.setItem('myHighlightsV2', JSON.stringify(highlights));
  }, [highlights]);

  const handleSelection = (id: string, e: React.MouseEvent<HTMLElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    
    const element = e.currentTarget;
    let start = 0;
    let end = 0;
    
    if (selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      const preCaretRange = range.cloneRange();
      preCaretRange.selectNodeContents(element);
      preCaretRange.setEnd(range.startContainer, range.startOffset);
      start = preCaretRange.toString().length;
      end = start + range.toString().length;
    }
    
    if (end > start) {
      setHighlights(prev => {
        const current = prev[id] || [];
        return { ...prev, [id]: [...current, { start, end }] };
      });
      selection.removeAllRanges(); // clear selection after capturing
    }
  };

  const removeHighlight = (id: string, start: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setHighlights(prev => {
      const current = prev[id] || [];
      return { ...prev, [id]: current.filter(h => h.start !== start) };
    });
  };

  const renderHighlightedText = (id: string, text: string) => {
    const questionHighlights = highlights[id] || [];
    if (questionHighlights.length === 0) return text;

    const merged = [...questionHighlights].sort((a,b) => a.start - b.start).reduce((acc, curr) => {
      if (acc.length === 0) return [curr];
      const last = acc[acc.length - 1];
      if (curr.start <= last.end) {
        last.end = Math.max(last.end, curr.end);
      } else {
        acc.push(curr);
      }
      return acc;
    }, [] as typeof questionHighlights);

    const parts = [];
    let currentIndex = 0;
    
    merged.forEach((h, i) => {
      if (h.start > currentIndex) {
        parts.push(<span key={`text-${i}`}>{text.substring(currentIndex, h.start)}</span>);
      }
      parts.push(
        <span 
          key={`mark-${i}`}
          className="bg-yellow-200 dark:bg-yellow-800/80 cursor-pointer"
          onClick={(e) => removeHighlight(id, h.start, e)}
          title="Click to remove highlight"
        >
          {text.substring(h.start, h.end)}
        </span>
      );
      currentIndex = h.end;
    });
    
    if (currentIndex < text.length) {
      parts.push(<span key={`text-end`}>{text.substring(currentIndex)}</span>);
    }
    
    return <>{parts}</>;
  };

  const [currentLecture, setCurrentLecture] = useState<string | null>(null);
  const [currentSource, setCurrentSource] = useState<string | null>(null);
  const [isCloudLoaded, setIsCloudLoaded] = useState(false);
  
  // App Settings (Synced from Firestore)
  const [lectureOrder, setLectureOrder] = useState<string[]>([]);
  const [globalTheme, setGlobalTheme] = useState<'dark' | 'light' | null>(null);
  
  // Quiz Generator States
  const [quizQuestions, setQuizQuestions] = useState<MCQ[] | null>(null);
  const [showQuizModal, setShowQuizModal] = useState(false);
  const [quizSources, setQuizSources] = useState<string[]>([]);
  const [quizCount, setQuizCount] = useState<number>(10);
  const [showProgressModal, setShowProgressModal] = useState(false);
  
  // Pagination / Exam Mode
  const [isExamMode, setIsExamMode] = useState(false);
  const [examCurrentIndex, setExamCurrentIndex] = useState(0);
  const [examTimeRemaining, setExamTimeRemaining] = useState<number | null>(null);

  // PWA Install Prompt
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (isExamMode && examTimeRemaining !== null && examTimeRemaining > 0) {
      interval = setInterval(() => {
        setExamTimeRemaining(prev => {
          if (prev === null || prev <= 1) {
            clearInterval(interval);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isExamMode, examTimeRemaining]);

  const formatTime = (seconds: number | null) => {
    if (seconds === null) return "--:--";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };
  
  // Custom Modal States (replacing window.prompt/confirm/alert)
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [uploadLectureName, setUploadLectureName] = useState("");
  const [uploadSourceName, setUploadSourceName] = useState("");
  const [isFlashcardUpload, setIsFlashcardUpload] = useState(false);
  const [expandedLectures, setExpandedLectures] = useState<Record<string, boolean>>({});
  const [editingQ, setEditingQ] = useState<MCQ | null>(null);
  const [editFormData, setEditFormData] = useState({ question: "", options: "", correctIdx: 0 });
  const [confirmState, setConfirmState] = useState<{message: string, action?: () => void} | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const adminEmail = 'dejavualaa@gmail.com';
  const isAdmin = useMemo(() => user?.email === adminEmail, [user]);

  // Firebase Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });
    return () => unsubscribe();
  }, []);

  // Firebase Firestore Listener
  useEffect(() => {
    // We use a simple query to avoid the need for composite indexes.
    // Sorting will be handled client-side if needed, though we already have a useMemo for filtering.
    const q = query(collection(db, 'questions'));
    
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const qs: MCQ[] = [];
      snapshot.forEach((doc) => {
        const data = doc.data();
        qs.push({ 
          id: doc.id, 
          question: data.question,
          options: data.options,
          correctAnswer: data.correctAnswer,
          lectureName: data.lectureName,
          source: data.source || undefined,
          indexInLecture: data.indexInLecture || 0,
          createdAt: data.createdAt
        });
      });
      setAllQuestions(qs);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'questions');
    });
    return () => unsubscribe();
  }, []);

  // Global App Settings Listener (Synchronizes order and theme)
  useEffect(() => {
    const unsubscribe = onSnapshot(doc(db, 'appSettings', 'global'), (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (data.order) setLectureOrder(data.order);
        if (data.theme) {
          setGlobalTheme(data.theme);
          // Apply theme from cloud
          const isDark = data.theme === 'dark';
          setIsDarkMode(isDark);
          if (isDark) {
            document.body.setAttribute('data-theme', 'dark');
          } else {
            document.body.removeAttribute('data-theme');
          }
        }
      }
    });
    return () => unsubscribe();
  }, []);

  // Theme and UI initialization
  useEffect(() => {
    if (isDarkMode) {
      document.body.setAttribute('data-theme', 'dark');
    }
  }, []);

  // Load Cloud Data on Login
  useEffect(() => {
    if (!user) {
      setIsCloudLoaded(false);
      return;
    }
    let didCancel = false;
    getDoc(doc(db, 'userProgress', user.uid)).then(snap => {
      if (didCancel) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data.savedQuestions) setSavedLibrary(data.savedQuestions);
        if (data.selectedAnswers) setSelectedAnswers(data.selectedAnswers);
      }
      setIsCloudLoaded(true);
    }).catch(e => {
      console.error("Failed to load cloud progress:", e);
      if (!didCancel) setIsCloudLoaded(true);
    });
    
    return () => { didCancel = true; };
  }, [user]);

  // Persistence for user progress
  useEffect(() => {
    localStorage.setItem('mySavedLibrary', JSON.stringify(savedLibrary));
    if (user && isCloudLoaded) {
      setDoc(doc(db, 'userProgress', user.uid), { savedQuestions: savedLibrary }, { merge: true }).catch(console.error);
    }
  }, [savedLibrary, user, isCloudLoaded]);

  useEffect(() => {
    localStorage.setItem('mySelectedAnswers', JSON.stringify(selectedAnswers));
    if (user && isCloudLoaded) {
      setDoc(doc(db, 'userProgress', user.uid), { selectedAnswers }, { merge: true }).catch(console.error);
    }
  }, [selectedAnswers, user, isCloudLoaded]);

  const toggleDarkMode = async () => {
    const nextValue = !isDarkMode;
    setIsDarkMode(nextValue);
    const themeStr = nextValue ? 'dark' : 'light';
    
    if (nextValue) {
      document.body.setAttribute('data-theme', 'dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.body.removeAttribute('data-theme');
      localStorage.setItem('theme', 'light');
    }

    if (isAdmin) {
      try {
        await setDoc(doc(db, 'appSettings', 'global'), { theme: themeStr }, { merge: true });
      } catch (e) {
        console.error("Failed to sync theme:", e);
      }
    }
  };

  const deleteQuestion = (id: string) => {
    if (!isAdmin) return;
    setConfirmState({
      message: "Are you sure you want to delete this question?",
      action: async () => {
        setConfirmState(null);
        try {
          await deleteDoc(doc(db, 'questions', id));
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `question:${id}`);
        }
      }
    });
  };

  const editQuestionInit = (mcq: MCQ) => {
    if (!isAdmin) return;
    setEditingQ(mcq);
    setEditFormData({
      question: mcq.question,
      options: mcq.options.join('\n'),
      correctIdx: mcq.correctAnswer
    });
  };

  const saveEditQuestion = async () => {
    if (!editingQ) return;
    
    // Enforce limits for options
    let opts = editFormData.options.split('\n').map(s => s.trim()).filter(s => s !== '');
    if (opts.length < 1) {
      setConfirmState({ message: "Must have at least one option/answer." });
      return;
    }
    if (opts.length > 10) opts = opts.slice(0, 10);

    // Enforce limits for correctAnswer index
    let correctIdx = editFormData.correctIdx;
    if (correctIdx < 0 || correctIdx >= opts.length) {
      setConfirmState({ message: `Correct answer index must be between 0 and ${opts.length - 1}.` });
      return;
    }
    
    // Enforce limits for question text
    const questionText = (editFormData.question.trim() || "Untitled Question").substring(0, 4000);

    try {
      await updateDoc(doc(db, 'questions', editingQ.id), {
        question: questionText,
        options: opts,
        correctAnswer: correctIdx
      });
      setEditingQ(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `question:${editingQ.id}`);
    }
  };

  const parseFlashcards = (text: string, lectureName: string, sourceName?: string) => {
    const parsed: any[] = [];
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let count = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      const parts = line.split(';');
      if (parts.length >= 2) {
        const question = parts[0].trim();
        const answer = parts.slice(1).join(';').trim();
        if (question && answer) {
          parsed.push({
            question: question.substring(0, 4000),
            options: [answer.substring(0, 4000)],
            correctAnswer: 0,
            lectureName: (lectureName || "Untitled Lecture").substring(0, 200),
            source: (sourceName || "").substring(0, 200),
            indexInLecture: count++
          });
        }
      }
    }
    return parsed;
  };

  const parseText = (text: string, lectureName: string, sourceName?: string) => {
    const parsed: any[] = [];
    
    const normalizedText = text.replace(/\r\n/g, '\n');
    // Split by newline that is followed by a number, a dot or paren, and a whitespace character.
    // This prevents splitting on decimals like "3.14" inside a question.
    const blocks = normalizedText.split(/\n(?=\s*\d+[\.\)]\s)/);
    let count = 0;
    
    blocks.forEach((block) => {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) return;
      
      const lines = trimmedBlock.split('\n').map(l => l.trim()).filter(l => l !== '');
      let qLines: string[] = [], options: string[] = [], correctIdx = 0;

      for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        
        // Allow up to J
        if (/^(ANS|ANSWER|Correct Answer|Correct|Key):\s*[A-J]/i.test(line)) {
          const parts = line.split(':');
          if (parts.length >= 2) {
            // Find the first alphabetical character after the colon
            const match = parts.slice(1).join(':').match(/[A-Za-z]/);
            if (match) {
              correctIdx = match[0].toUpperCase().charCodeAt(0) - 65;
            }
          }
          continue;
        }
        
        if (line.toUpperCase().startsWith('EXPLANATION:')) break;

        // Match options A to J
        const optMatch = line.match(/^\[?([A-Ja-j])\]?[\.\)\-]\s+(.*)/);
        if (optMatch) {
          options.push(optMatch[2].trim());
          continue;
        }

        if (options.length === 0) {
          if (qLines.length === 0) {
            line = line.replace(/^\s*\d+[\.\)]\s*/, '');
          }
          if (line) qLines.push(line);
        } else {
          options[options.length - 1] += " " + line;
        }
      }

      if (options.length > 1) {
        const finalOptions = options.map(o => o || "empty option").slice(0, 10);
        const qText = (qLines.join('\n').trim() || "Untitled Question").substring(0, 4000);
        parsed.push({ 
          question: qText, 
          options: finalOptions, 
          correctAnswer: correctIdx >= finalOptions.length ? 0 : (correctIdx < 0 ? 0 : correctIdx),
          lectureName: (lectureName || "Untitled Lecture").substring(0, 200),
          source: (sourceName || "").substring(0, 200),
          indexInLecture: count++
        });
      }
    });
    return parsed;
  };

  const handleFileUpload = (event: ChangeEvent<HTMLInputElement>) => {
    if (!isAdmin) return;
    
    const file = event.target.files?.[0];
    if (!file) return;

    setPendingFile(file);
    setIsFlashcardUpload(false);
    // If uploadLectureName was already set (e.g. via direct lecture "plus" button), keep it.
    // Otherwise, default to the filename.
    if (!uploadLectureName) {
      setUploadLectureName(file.name.replace(/\.[^/.]+$/, ""));
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const processUpload = () => {
    if (!pendingFile) return;

    const nameToUse = uploadLectureName.trim() || pendingFile.name.replace(/\.[^/.]+$/, "");
    const sourceToUse = uploadSourceName.trim();
    const exists = lectures.some((l) => l.name === nameToUse);
    
    const doUpload = () => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const text = e.target?.result as string;
          
          let newQuestions: any[] = [];
          newQuestions = isFlashcardUpload 
            ? parseFlashcards(text, nameToUse, sourceToUse)
            : parseText(text, nameToUse, sourceToUse);
          
          if (newQuestions.length > 0) {
            // Firestore max batch size is 500. We use 400 to be safe.
            const chunkSize = 400;
            for (let i = 0; i < newQuestions.length; i += chunkSize) {
              const chunk = newQuestions.slice(i, i + chunkSize);
              const batch = writeBatch(db);
              chunk.forEach(q => {
                const newDocRef = doc(collection(db, 'questions'));
                batch.set(newDocRef, {
                  ...q,
                  createdAt: serverTimestamp()
                });
              });
              await batch.commit();
            }
            setIsLibraryView(false);
            setCurrentLecture(nameToUse);
          } else {
             console.error("No valid questions found in file.");
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, 'questions');
        } finally {
          setPendingFile(null);
        }
      };
      reader.readAsText(pendingFile);
    };

    if (exists) {
      setConfirmState({
        message: `A lecture named "${nameToUse}" already exists. Do you want to append these questions to it?`,
        action: () => {
          setConfirmState(null);
          doUpload();
        }
      });
    } else {
      doUpload();
    }
  };

  const toggleBookmark = (mcq: MCQ) => {
    const isBookmarked = savedLibrary.some(q => q.id === mcq.id);
    if (isBookmarked) {
      setSavedLibrary(prev => prev.filter(q => q.id !== mcq.id));
    } else {
      setSavedLibrary(prev => [...prev, mcq]);
    }
  };

  const clearExam = () => {
    if (!isAdmin) return;
    setConfirmState({
      message: "This will PERMANENTLY DELETE all questions from the cloud database. Continue?",
      action: async () => {
        setConfirmState(null);
        try {
          const chunkSize = 400;
          for (let i = 0; i < allQuestions.length; i += chunkSize) {
            const chunk = allQuestions.slice(i, i + chunkSize);
            const batch = writeBatch(db);
            chunk.forEach(q => {
              batch.delete(doc(db, 'questions', q.id));
            });
            await batch.commit();
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, 'questions');
        }
      }
    });
  };

  const deleteLecture = (name: string) => {
    if (!isAdmin) return;
    setConfirmState({
      message: `Are you sure you want to delete ALL questions in "${name}"?`,
      action: async () => {
        setConfirmState(null);
        try {
          const questionsToDelete = allQuestions.filter(q => q.lectureName === name);
          const chunkSize = 400;
          for (let i = 0; i < questionsToDelete.length; i += chunkSize) {
            const chunk = questionsToDelete.slice(i, i + chunkSize);
            const batch = writeBatch(db);
            chunk.forEach(q => {
              batch.delete(doc(db, 'questions', q.id));
            });
            await batch.commit();
          }
          if (currentLecture === name) setCurrentLecture(null);
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `lecture:${name}`);
        }
      }
    });
  };

  const deleteSource = (lectureName: string, sourceName: string) => {
    if (!isAdmin) return;
    setConfirmState({
      message: `Are you sure you want to delete ALL questions in "${lectureName}" source "${sourceName}"?`,
      action: async () => {
        setConfirmState(null);
        try {
          const questionsToDelete = allQuestions.filter(q => q.lectureName === lectureName && (q.source || 'Default') === sourceName);
          const chunkSize = 400;
          for (let i = 0; i < questionsToDelete.length; i += chunkSize) {
            const chunk = questionsToDelete.slice(i, i + chunkSize);
            const batch = writeBatch(db);
            chunk.forEach(q => {
              batch.delete(doc(db, 'questions', q.id));
            });
            await batch.commit();
          }
          if (currentLecture === lectureName && currentSource === sourceName) {
             setCurrentSource(null);
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `source:${lectureName}:${sourceName}`);
        }
      }
    });
  };

  const sortedAllQuestions = useMemo(() => {
    return [...allQuestions].sort((a, b) => {
      const nameA = (a.lectureName || 'Unknown').trim();
      const nameB = (b.lectureName || 'Unknown').trim();
      
      if (nameA !== nameB) {
        const idxA = lectureOrder.indexOf(nameA);
        const idxB = lectureOrder.indexOf(nameB);
        
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return nameA.localeCompare(nameB);
      }
      if (a.indexInLecture !== b.indexInLecture) {
        return a.indexInLecture - b.indexInLecture;
      }
      const timeA = (a as any).createdAt?.toMillis?.() || 0;
      const timeB = (b as any).createdAt?.toMillis?.() || 0;
      return timeA - timeB;
    });
  }, [allQuestions, lectureOrder]);

  const lectures = useMemo(() => {
    const source = isLibraryView ? savedLibrary : sortedAllQuestions;
    const lectureMap = new Map<string, { totalCount: number, sources: Record<string, number> }>();

    source.forEach(q => {
      const name = (q.lectureName || 'Unknown').trim();
      const qSource = (q.source || 'Default').trim();
      
      if (!lectureMap.has(name)) {
        lectureMap.set(name, { totalCount: 0, sources: {} });
      }
      const data = lectureMap.get(name)!;
      data.totalCount++;
      data.sources[qSource] = (data.sources[qSource] || 0) + 1;
    });
    
    const entries = Array.from(lectureMap.entries()).map(([name, data]) => {
      return {
        name,
        totalCount: data.totalCount,
        sources: Object.entries(data.sources).map(([sourceName, count]) => ({ sourceName, count })).sort((a, b) => a.sourceName.localeCompare(b.sourceName))
      };
    });

    return entries.sort((a, b) => {
      const normalizedA = a.name;
      const normalizedB = b.name;
      const idxA = lectureOrder.indexOf(normalizedA);
      const idxB = lectureOrder.indexOf(normalizedB);
      
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return normalizedA.localeCompare(normalizedB);
    });
  }, [sortedAllQuestions, savedLibrary, isLibraryView, lectureOrder]);

  const filteredQuestions = useMemo(() => {
    let source = quizQuestions ? quizQuestions : (isLibraryView ? savedLibrary : sortedAllQuestions);
    if (!quizQuestions && currentLecture) {
      source = source.filter(q => (q.lectureName || 'Unknown').trim() === currentLecture);
      if (currentSource) {
        source = source.filter(q => (q.source || 'Default').trim() === currentSource);
      }
    }

    if (!searchQuery.trim()) return source;
    const queryStr = searchQuery.toLowerCase();
    return source.filter(q => 
      q.question.toLowerCase().includes(queryStr) || 
      q.options.some(opt => opt.toLowerCase().includes(queryStr))
    );
  }, [allQuestions, savedLibrary, isLibraryView, searchQuery, currentLecture, quizQuestions]);

  // Reset pagination index only when the active filter context changes
  useEffect(() => {
    setExamCurrentIndex(0);
  }, [isLibraryView, searchQuery, currentLecture, currentSource, quizQuestions]);

  // Update timer length when questions change or exam mode toggles
  useEffect(() => {
    if (isExamMode) {
      setExamTimeRemaining(filteredQuestions.length * 60);
    }
  }, [filteredQuestions.length, isExamMode]);

  const progressStats = useMemo(() => {
    let solved = 0;
    let correct = 0;
    let wrong = 0;
    const wrongQs: MCQ[] = [];

    // Compute over all questions available in the current context
    // If they want global stats, we use allQuestions. Let's use allQuestions for global stats.
    allQuestions.forEach(q => {
      const selected = selectedAnswers[q.id];
      if (selected !== undefined) {
        solved++;
        if (selected === q.correctAnswer) {
          correct++;
        } else {
          wrong++;
          wrongQs.push(q);
        }
      }
    });

    return { solved, correct, wrong, wrongQs };
  }, [allQuestions, selectedAnswers]);

  const triggerDownload = (content: string, filename: string) => {
    const blob = new Blob(['\ufeff', content], { type: 'application/msword' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadWord = (specificLecture?: string | React.MouseEvent, specificSource?: string) => {
    let qArray = filteredQuestions;
    if (typeof specificLecture === 'string') {
      const baseArray = isLibraryView ? savedLibrary : sortedAllQuestions;
      qArray = baseArray.filter(q => q.lectureName === specificLecture);
      if (typeof specificSource === 'string') {
        qArray = qArray.filter(q => (q.source || 'Default') === specificSource);
      }
    }
    
    if (qArray.length === 0) {
      setConfirmState({ message: "No questions to download!" });
      return;
    }

    const groupedQs = qArray.reduce((acc, q) => {
      const lecture = q.lectureName || 'Unknown Lecture';
      if (!acc[lecture]) acc[lecture] = [];
      acc[lecture].push(q);
      return acc;
    }, {} as Record<string, MCQ[]>);

    let content = `
        <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
        <head><meta charset='utf-8'><title>Exam Export</title>
        <style>
            body { font-family: "Segoe UI", Arial, sans-serif; font-size: 11pt; line-height: 1.4; color: #1f2937; }
            .lecture-title { font-size: 16pt; font-weight: bold; margin-top: 24pt; margin-bottom: 12pt; border-bottom: 2px solid #ccc; padding-bottom: 4pt; color: #111827; }
            .question { font-weight: bold; margin-top: 18pt; margin-bottom: 6pt; font-size: 12pt; }
            .option { margin-bottom: 4pt; margin-left: 20pt; padding: 2pt 5pt; }
            .correct { background-color: #dcfce7; color: #166534; font-weight: bold; }
        </style>
        </head><body>
    `;

    const sortedLectures = Object.entries(groupedQs).sort((a, b) => {
      const idxA = lectureOrder.indexOf(a[0]);
      const idxB = lectureOrder.indexOf(b[0]);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a[0].localeCompare(b[0]);
    });

    let qNum = 1;
    (sortedLectures as [string, MCQ[]][]).forEach(([lectureName, questions]) => {
      content += `<div class="lecture-title">${lectureName}</div>`;
      questions.forEach(q => {
        content += `<div class="question">${qNum}. ${q.question.replace(/\n/g, '<br>')}</div>`;
        qNum++;
        q.options.forEach((opt, idx) => {
          const isCorrect = (idx === q.correctAnswer);
          const style = isCorrect ? "background-color: #dcfce7; font-weight: bold; color: #166534;" : "";
          content += `<p style="margin: 0; margin-bottom: 4pt; margin-left: 20pt; padding: 2pt 5pt; ${style}">${letters[idx]} ${opt}</p>`;
        });
        content += `<hr style="margin-top:20px; border: 0; border-top: 1px solid #eee;">`;
      });
    });

    content += "</body></html>";
    const filename = typeof specificLecture === 'string' ? specificLecture.replace(/[^a-z0-9]/gi, '_') : (isLibraryView ? 'Saved_Library' : 'My_Exam');
    triggerDownload(content, filename + '.doc');
  };

  const downloadRapidNotes = (specificLecture?: string | React.MouseEvent) => {
    let qArray = filteredQuestions;
    if (typeof specificLecture === 'string') {
      const baseArray = isLibraryView ? savedLibrary : sortedAllQuestions;
      qArray = baseArray.filter(q => q.lectureName === specificLecture);
    }
    
    if (qArray.length === 0) {
      setConfirmState({ message: "No questions to process!" });
      return;
    }

    const groupedQs = [...qArray].sort((a, b) => a.question.localeCompare(b.question)).reduce((acc, q) => {
      const lecture = q.lectureName || 'Unknown Lecture';
      if (!acc[lecture]) acc[lecture] = [];
      acc[lecture].push(q);
      return acc;
    }, {} as Record<string, MCQ[]>);

    let content = `
        <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
        <head><meta charset='utf-8'><title>Rapid Notes</title>
        <style>
            body { font-family: Arial, sans-serif; font-size: 12pt; }
            .lecture-title { font-size: 16pt; font-weight: bold; margin-top: 24pt; margin-bottom: 12pt; border-bottom: 2px solid #ccc; padding-bottom: 4pt; color: #111827; }
            .item { margin-bottom: 20px; padding-bottom: 10px; border-bottom: 1px solid #eee; }
            .q-text { font-weight: bold; color: #1f2937; margin-bottom: 5px; }
            .a-text { color: #166534; font-weight: bold; padding-left: 20px; border-left: 3px solid #10b981; }
        </style>
        </head><body>
        <h1 style="text-align:center; color:#2563eb;">High-Yield Rapid Review Notes</h1>
        <hr>
    `;

    const sortedLectures = Object.entries(groupedQs).sort((a, b) => {
      const idxA = lectureOrder.indexOf(a[0]);
      const idxB = lectureOrder.indexOf(b[0]);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a[0].localeCompare(b[0]);
    });

    let qNum = 1;
    (sortedLectures as [string, MCQ[]][]).forEach(([lectureName, questions]) => {
      content += `<div class="lecture-title">${lectureName}</div>`;
      questions.forEach(q => {
        const correctAnswerText = q.options[q.correctAnswer];
        content += `
            <div class="item">
                <div class="q-text">${qNum}. Q: ${q.question.replace(/\n/g, '<br>')}</div>
                <div class="a-text">Fact: ${correctAnswerText}</div>
            </div>
        `;
        qNum++;
      });
    });

    content += "</body></html>";
    const filename = typeof specificLecture === 'string' ? specificLecture.replace(/[^a-z0-9]/gi, '_') + '_Notes' : 'Rapid_Review_Notes';
    triggerDownload(content, filename + '.doc');
  };

  const renderCard = (mcq: MCQ, index?: number, arr?: MCQ[]) => {
    const selectedIdx = selectedAnswers[mcq.id];
    const isAnswered = selectedIdx !== undefined;
    const isSaved = savedLibrary.some(q => q.id === mcq.id);

    // Standard Layout Card Styles
    const cardWrapperClass = `bg-[var(--card-bg)] border border-[var(--border-color)] rounded-xl p-6 shadow-sm hover:shadow-md relative group transition-shadow ${isExamMode ? 'mb-1' : 'mb-6'}`;
    const qTextClass = "text-lg md:text-xl font-medium leading-relaxed tracking-tight text-[var(--text-color)]";

    const getOptionClass = (isCorrect: boolean, isSelected: boolean, showAsFlashcard: boolean) => {
      let base = "flex items-center cursor-pointer transition-all gap-3 p-4 border border-[var(--border-color)] rounded-lg mt-3 ";
      
      if (showAsFlashcard && !isAnswered) {
        base += "justify-center items-center font-bold text-[var(--accent-color)] ";
      }

      let statusClass = "hover:border-[var(--accent-color)] hover:bg-[var(--bg-color)] text-[var(--text-color)] ";
      if (isAnswered) {
        if (isCorrect) statusClass = "bg-[var(--correct-bg)] border-[var(--correct-border)] text-[var(--correct-text)] ring-1 ring-[var(--correct-border)] ";
        else if (isSelected) statusClass = "bg-[var(--incorrect-bg)] border-[var(--incorrect-border)] text-[var(--incorrect-text)] opacity-80 ";
        else statusClass = "opacity-50 border-[var(--border-color)] ";
      }
      return base + statusClass;
    };

    const letterClass = "inline-flex items-center justify-center font-bold bg-[var(--bg-color)] text-[var(--text-color)] border border-[var(--border-color)] shadow-sm shrink-0 w-8 h-8 rounded-md mr-3 text-sm";
    const optTextClass = "leading-snug text-base";

    return (
      <div key={mcq.id} className={cardWrapperClass}>
        <div className="flex justify-between items-start mb-6">
          <div className="whitespace-pre-wrap flex-1 pr-4">
            <h3 
              className={qTextClass}
              onMouseUp={(e) => handleSelection(mcq.id, e)}
              title="Select text to highlight"
            >
              {renderHighlightedText(mcq.id, mcq.question)}
            </h3>
            <div className="mt-4 text-xs font-medium text-[var(--text-muted)] flex items-center gap-2">
              <span className="bg-[var(--bg-color)] px-2 py-1 rounded bg-opacity-50 border border-[var(--border-color)]">{mcq.lectureName}</span>
              {mcq.source && mcq.source !== 'Default' && (
                <span className="bg-[var(--bg-color)] px-2 py-1 rounded bg-opacity-50 border border-[var(--border-color)]">{mcq.source}</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 h-8">
            {isAdmin && !isExamMode && (
              <div className={`flex gap-0.5 mr-2 bg-[var(--bg-color)] p-0.5 border border-[var(--border-color)] rounded-md opacity-60 hover:opacity-100 transition-opacity`}>
                <button 
                  onClick={() => editQuestionInit(mcq)}
                  className={`hover:bg-[var(--accent-color)] hover:text-white transition-colors flex items-center gap-1 p-1 px-2 rounded-sm text-[10px] uppercase font-bold tracking-wider`}
                  title="Edit Question"
                >
                  <Plus size={12} /> Edit
                </button>
                <button 
                  onClick={() => deleteQuestion(mcq.id)}
                  className={`hover:bg-red-500 hover:text-white transition-colors flex items-center justify-center text-red-500 w-6 p-1 rounded-sm`}
                  title="Delete Question"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )}
            {isAdmin && (
              <button
                onClick={() => editQuestionInit(mcq)}
                className="text-[var(--text-muted)] hover:text-[var(--text-color)] transition-colors flex items-center justify-center p-1"
                title="Edit Question"
              >
                <Edit3 size={18} />
              </button>
            )}
            <button 
              onClick={() => toggleBookmark(mcq)}
              className={`border-none bg-none cursor-pointer transition-transform hover:scale-110 leading-none text-2xl flex items-center justify-center p-1 ${isSaved ? 'text-[#f59e0b]' : 'text-[var(--text-muted)]'}`}
            >
              {isSaved ? '★' : '☆'}
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-3 mt-2">
          {mcq.options.map((opt, idx) => {
            const isCorrect = idx === mcq.correctAnswer;
            const isSelected = idx === selectedIdx;
            const showAsFlashcard = mcq.options.length === 1;
            
            return (
              <label 
                key={idx}
                className={getOptionClass(isCorrect, isSelected, showAsFlashcard)}
              >
                <input 
                  type="radio" 
                  name={`q-${mcq.id}`}
                  className="hidden"
                  disabled={isAnswered}
                  checked={isSelected}
                  onChange={() => setSelectedAnswers(prev => ({ ...prev, [mcq.id]: idx }))}
                />
                <span className={showAsFlashcard && !isAnswered ? "" : "flex-grow flex items-center"}>
                  {!showAsFlashcard && (
                    <span className={letterClass}>
                      {letters[idx]}
                    </span>
                  )}
                  <span className={optTextClass}>{showAsFlashcard && !isAnswered ? "Show Answer" : opt}</span>
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen">
      {/* Navigation */}
      {!isExamMode && (
      <nav className="bg-[var(--nav-bg)] border-b border-[var(--border-color)] p-2.5 px-5 flex flex-wrap justify-between items-center sticky top-0 z-50 gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl font-bold mr-2.5 flex items-center gap-2 text-[var(--accent-color)]">
            <BookOpen size={24} />
            <span className="text-[var(--text-color)]">MCQ Bank</span>
          </h1>
          
          {isAdmin && (
            <>
              <button 
                className="bg-[var(--accent-color)] text-white border-none py-1.5 px-3 rounded hover:bg-[var(--accent-hover)] transition-colors flex items-center gap-2 text-sm font-semibold"
                onClick={() => {
                  setUploadLectureName(""); // Clear any pre-filled name
                  fileInputRef.current?.click();
                }}
              >
                📁 Upload Qs
              </button>
              <input type="file" ref={fileInputRef} className="hidden" accept=".txt" onChange={handleFileUpload} />
            </>
          )}

          <button 
            className="border border-[var(--border-color)] py-1.5 px-3 rounded text-sm hover:bg-[var(--bg-color)] transition-colors"
            onClick={() => {
              setIsLibraryView(!isLibraryView);
              setSearchQuery('');
              setQuizQuestions(null);
            }}
          >
            {isLibraryView ? "📝 Back to Bank" : "📚 Saved Library"}
          </button>
          
          <button 
            className="border border-[var(--border-color)] py-1.5 px-3 rounded text-sm hover:bg-[var(--bg-color)] transition-colors flex items-center gap-1"
            onClick={() => {
              const all: string[] = [];
              lectures.forEach(l => l.sources.forEach(s => all.push(`${l.name}:::${s.sourceName}`)));
              setQuizSources(all);
              setShowQuizModal(true);
            }}
          >
            🎲 Random Quiz
          </button>
          
          <button 
            className="border border-[var(--border-color)] py-1.5 px-3 rounded text-sm hover:bg-[var(--bg-color)] transition-colors flex items-center gap-1"
            onClick={() => setShowProgressModal(true)}
          >
            📈 Progress
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input 
            type="text" 
            placeholder="Search..." 
            className="px-3 py-1.5 border border-[var(--border-color)] rounded bg-[var(--bg-color)] text-[var(--text-color)] text-sm focus:outline-none w-44"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          
          <button className="p-2 border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] text-lg leading-none" onClick={toggleDarkMode}>
            🌗
          </button>

          {deferredPrompt && (
            <button 
              onClick={handleInstallClick}
              className="bg-[var(--accent-color)] text-white py-1.5 px-3 rounded text-sm hover:bg-[var(--accent-hover)] font-semibold flex items-center gap-2"
            >
              <Download size={16} /> Install App
            </button>
          )}

          <button className="border border-[var(--border-color)] py-1.5 px-3 rounded text-sm hover:bg-[var(--bg-color)] flex items-center gap-2" onClick={downloadWord}>
            💾 Word (Full)
          </button>

          <button className="bg-[#10b981] text-white border-none py-1.5 px-3 rounded hover:bg-[#059669] text-sm font-semibold flex items-center gap-2" onClick={downloadRapidNotes}>
            ⚡ Word (Notes)
          </button>

          {user ? (
            <button 
              onClick={signOut}
              className="p-2 border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] text-[var(--text-muted)] flex items-center gap-2 text-xs"
              title={`Logged in as ${user.email}`}
            >
              <LogOut size={16} />
              <span className="hidden sm:inline">Logout</span>
            </button>
          ) : (
            <button 
              onClick={signIn}
              className="p-2 border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] text-[var(--text-muted)] flex items-center gap-2 text-xs"
            >
              <LogIn size={16} />
              <span className="hidden sm:inline">Login to Save</span>
            </button>
          )}
        </div>
      </nav>
      )}

      <div className={`flex ${isExamMode ? 'min-h-screen bg-[var(--bg-color)]' : 'min-h-[calc(100vh-64px)]'}`}>
        {!isExamMode && (
          <aside className="w-64 bg-[var(--nav-bg)] border-r border-[var(--border-color)] shrink-0 hidden md:block overflow-y-auto max-h-[calc(100vh-64px)] sticky top-[64px]">
            <div className="p-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-4">
                Lectures
              </h3>
            <div className="flex flex-col gap-1">
              <button 
                onClick={() => { setCurrentLecture(null); setQuizQuestions(null); }}
                className={`text-left px-3 py-2 rounded-md transition-colors text-sm font-medium flex justify-between items-center mb-1 ${!currentLecture && !quizQuestions ? 'bg-[var(--accent-color)] text-white' : 'hover:bg-[var(--bg-color)]'}`}
              >
                <span>Full Bank</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded ${!currentLecture && !quizQuestions ? 'bg-white/20' : 'bg-[var(--bg-color)] text-[var(--text-muted)]'}`}>
                  {isLibraryView ? savedLibrary.length : allQuestions.length}
                </span>
              </button>

              <Reorder.Group 
                axis="y" 
                values={lectures.map(l => l.name)} 
                onReorder={async (newNames) => {
                  if (!isAdmin) return;
                  setLectureOrder(newNames);
                  try {
                    await setDoc(doc(db, 'appSettings', 'global'), { order: newNames }, { merge: true });
                  } catch (e) {
                    console.error("Failed to save order:", e);
                  }
                }}
                className="flex flex-col gap-1"
              >
              
              {lectures.map((l) => (
                <Reorder.Item 
                  key={l.name} 
                  value={l.name}
                  dragListener={isAdmin}
                  className="group relative flex flex-col"
                >
                  <div className="flex items-center w-full">
                    {l.sources.length > 0 && l.sources[0].sourceName !== 'Default' ? (
                      <button 
                        onClick={(e) => { e.stopPropagation(); setExpandedLectures(prev => ({...prev, [l.name]: !prev[l.name]})); }}
                        onPointerDown={(e) => e.stopPropagation()}
                        className="p-1 mr-1 text-[var(--text-muted)] hover:text-[var(--text-color)] flex-shrink-0"
                      >
                        {expandedLectures[l.name] ? <Minus size={14} /> : <Plus size={14} />}
                      </button>
                    ) : <div className="w-6 flex-shrink-0"></div>}
                    <button 
                      onClick={(e) => { 
                        e.stopPropagation();
                        setCurrentLecture(l.name); 
                        setCurrentSource(null); 
                        setQuizQuestions(null); 
                        setIsLibraryView(false); 
                        setExamCurrentIndex(0);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      className={`flex-1 text-left py-2 pr-3 rounded-md transition-colors text-sm font-medium flex justify-between items-center ${isAdmin ? 'cursor-grab active:cursor-grabbing' : ''} ${currentLecture === l.name && !currentSource && !quizQuestions ? 'bg-[var(--accent-color)] text-white px-2 -ml-2' : 'hover:bg-[var(--bg-color)]'}`}
                    >
                      <span className="truncate mr-2 pointer-events-none">{l.name}</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded pointer-events-none ${currentLecture === l.name && !currentSource && !quizQuestions ? 'bg-white/20' : 'bg-[var(--bg-color)] text-[var(--text-muted)]'}`}>
                        {l.totalCount}
                      </span>
                    </button>
                  </div>
                  
                  {expandedLectures[l.name] && l.sources.length > 0 && l.sources[0].sourceName !== 'Default' && (
                    <div className="ml-6 flex flex-col gap-1 mt-1 border-l-2 border-[var(--border-color)] pl-2">
                      {l.sources.map(src => (
                        <div key={`${l.name}::${src.sourceName}`} className="group/src relative flex">
                          <button
                            onClick={(e) => { 
                              e.stopPropagation();
                              setCurrentLecture(l.name); 
                              setCurrentSource(src.sourceName); 
                              setQuizQuestions(null); 
                              setIsLibraryView(false); 
                              setExamCurrentIndex(0);
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            className={`flex-1 text-left px-2 py-1 rounded-md transition-colors text-xs flex justify-between items-center ${currentLecture === l.name && currentSource === src.sourceName && !quizQuestions ? 'bg-[var(--accent-color)] text-white' : 'hover:bg-[var(--bg-color)] text-[var(--text-color)]'}`}
                          >
                            <span className="truncate mr-2 pointer-events-none">{src.sourceName}</span>
                            <span className={`text-[9px] px-1 py-0.5 rounded pointer-events-none ${currentLecture === l.name && currentSource === src.sourceName && !quizQuestions ? 'bg-white/20' : 'bg-[var(--border-color)] text-[var(--text-muted)]'}`}>
                              {src.count}
                            </span>
                          </button>
                          <div className="absolute right-[0px] top-0 opacity-0 group-hover/src:opacity-100 flex gap-0.5 items-center bg-[var(--nav-bg)] rounded h-full">
                            <button 
                              onClick={(e) => {
                                e.stopPropagation();
                                downloadWord(l.name, src.sourceName);
                              }}
                              className="p-0.5 px-1 text-blue-500 hover:bg-blue-50 rounded transition-colors h-full flex items-center"
                              title="Download Source"
                            >
                              <Download size={12} />
                            </button>
                            {isAdmin && (
                              <button 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteSource(l.name, src.sourceName);
                                }}
                                className="p-0.5 px-1 text-red-500 hover:bg-red-50 rounded transition-colors h-full flex items-center"
                                title="Delete Source"
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="absolute right-[-10px] top-2 opacity-0 group-hover:opacity-100 flex gap-0.5 items-center mr-1 bg-[var(--nav-bg)] rounded">
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        downloadWord(l.name);
                      }}
                      className="p-0.5 text-blue-500 hover:bg-blue-50 rounded transition-colors"
                      title="Download Lecture"
                    >
                      <Download size={14} />
                    </button>
                    {isAdmin && (
                      <>
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            setUploadLectureName(l.name);
                            setUploadSourceName("");
                            fileInputRef.current?.click();
                          }}
                          className="p-0.5 text-[var(--accent-color)] hover:bg-[var(--bg-color)] rounded transition-colors"
                          title="Add more questions"
                        >
                          <Plus size={14} />
                        </button>
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteLecture(l.name);
                          }}
                          className="p-0.5 text-red-500 hover:bg-red-50 rounded transition-colors"
                          title="Delete Lecture"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </Reorder.Item>
              ))}
            </Reorder.Group>

            {lectures.length === 0 && (
                <p className="text-xs text-[var(--text-muted)] italic px-3 py-2">No lectures found.</p>
              )}

              {quizQuestions && (
                <button 
                  className={`w-full mt-2 text-left px-3 py-2 rounded-md transition-colors text-sm font-medium flex justify-between items-center bg-[var(--accent-color)] text-white`}
                >
                  <span className="truncate mr-2">🎲 Random Quiz</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded bg-white/20`}>
                    {quizQuestions.length}
                  </span>
                </button>
              )}
            </div>
          </div>
        </aside>
        )}

        <main className={`flex-grow p-4 md:p-6 pb-20 w-full mx-auto max-w-[1400px]`}>
          <h2 className={`text-2xl font-bold mb-5 border-b-2 border-[var(--border-color)] pb-2.5 flex items-center gap-3 ${isExamMode ? 'hidden' : ''}`}>
            {quizQuestions ? "🎲 Random Quiz" : (isLibraryView ? "Saved Library" : "Main Question Bank")}
            {currentLecture && !quizQuestions && (
              <span className="text-sm font-normal text-[var(--text-muted)] bg-[var(--bg-color)] px-2 py-0.5 rounded">
                {currentLecture}
              </span>
            )}
          </h2>

          <div className="flex flex-col gap-0">
            {filteredQuestions.length > 0 ? (
              isExamMode ? (
                <div className="flex flex-col gap-6 w-full">
                  <div className="flex flex-col gap-4 w-full">
                    <div className="flex justify-between items-center -mb-2">
                      <button 
                        onClick={() => setExamCurrentIndex(p => Math.max(0, p - 1))}
                        disabled={examCurrentIndex === 0}
                        className="p-2 border border-[var(--border-color)] rounded-lg shadow-sm hover:bg-[var(--bg-color)] hover:border-[var(--accent-color)] transition-all disabled:opacity-30 disabled:cursor-not-allowed text-[var(--accent-color)] bg-[var(--card-bg)]"
                        title="Previous Question"
                      >
                        <ArrowLeft size={24} />
                      </button>

                      <div className="flex items-center gap-3 text-sm font-semibold bg-[var(--card-bg)] px-4 py-2 rounded-xl shadow-sm border border-[var(--border-color)]">
                        <span className="text-[var(--accent-color)] flex items-center">
                          {examCurrentIndex + 1} / {filteredQuestions.length}
                        </span>
                        <div className="w-px h-4 bg-[var(--border-color)]"></div>
                        <span className={`font-mono flex items-center gap-2 ${examTimeRemaining !== null && examTimeRemaining < 60 ? 'text-red-500 animate-pulse' : 'text-[var(--text-color)]'}`}>
                          🕒 {formatTime(examTimeRemaining)}
                        </span>
                        <div className="w-px h-4 bg-[var(--border-color)]"></div>
                        <button 
                          onClick={() => setIsExamMode(false)}
                          className="text-xs text-[var(--text-muted)] hover:text-[var(--text-color)] transition-colors"
                        >
                          Exit 
                        </button>
                      </div>

                      {examCurrentIndex < filteredQuestions.length - 1 ? (
                        <button 
                          onClick={() => setExamCurrentIndex(p => Math.min(filteredQuestions.length - 1, p + 1))}
                          className="p-2 bg-[var(--accent-color)] text-white shadow-sm rounded-lg hover:bg-[var(--accent-hover)] transition-all hover:shadow"
                          title="Next Question"
                        >
                          <ArrowRight size={24} />
                        </button>
                      ) : (
                        <button 
                          onClick={() => {
                            setExamCurrentIndex(0);
                            setIsExamMode(false);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="px-5 py-2 bg-green-600 text-white shadow-sm rounded-lg hover:bg-green-700 transition-all font-medium text-sm hover:shadow"
                        >
                          Finish
                        </button>
                      )}
                    </div>

                    {renderCard(filteredQuestions[Math.min(examCurrentIndex, filteredQuestions.length - 1)], Math.min(examCurrentIndex, filteredQuestions.length - 1), filteredQuestions)}
                  </div>

                  <div className="w-full flex flex-wrap gap-1.5 p-3 border border-[var(--border-color)] bg-[var(--card-bg)] rounded-xl shadow-sm content-start">
                    {filteredQuestions.map((q, idx) => {
                      const isCorrect = selectedAnswers[q.id] === q.correctAnswer;
                      const isAnswered = selectedAnswers[q.id] !== undefined;
                      const isCurrent = idx === Math.min(examCurrentIndex, filteredQuestions.length - 1);
                      
                      let badgeClass = "w-8 h-8 rounded shrink-0 flex items-center justify-center font-medium text-xs cursor-pointer transition-all ";
                      if (isCurrent) {
                        badgeClass += "ring-2 ring-[var(--accent-color)] ring-offset-2 ring-offset-[var(--bg-color)] ";
                      }
                      
                      if (!isAnswered) {
                        badgeClass += "bg-[var(--bg-color)] border border-[var(--border-color)] text-[var(--text-color)] hover:border-[var(--accent-color)]";
                      } else if (isCorrect) {
                        badgeClass += "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300 border border-green-300 dark:border-green-800";
                      } else {
                        badgeClass += "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300 border border-red-300 dark:border-red-800";
                      }

                      return (
                        <button
                          key={q.id}
                          onClick={() => setExamCurrentIndex(idx)}
                          className={badgeClass}
                          title={`Question ${idx + 1}`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex justify-between items-center text-sm font-semibold text-[var(--text-color)] mb-4 border border-[var(--border-color)] bg-[var(--bg-color)] p-2 rounded-lg">
                    <span>Scroll Mode • {filteredQuestions.length} Questions</span>
                    <button 
                      onClick={() => setIsExamMode(true)}
                      className="px-2 py-1 text-xs border border-[var(--border-color)] rounded hover:bg-[var(--border-color)] transition-colors"
                    >
                      Enter Focus Mode
                    </button>
                  </div>
                  {filteredQuestions.map(renderCard)}
                </>
              )
            ) : (
              <div className="text-center py-24 text-[var(--text-muted)]">
                <h3 className="text-xl font-semibold mb-2">No questions found.</h3>
                {currentLecture ? (
                  <button onClick={() => setCurrentLecture(null)} className="text-[var(--accent-color)] hover:underline">Clear lecture filter</button>
                ) : (
                  <p>{isLibraryView ? "Save questions to your library to see them here." : "Stay tuned! The admin will upload questions soon."}</p>
                )}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Upload Name Modal */}
      {pendingFile && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 text-[var(--text-color)]">
          <div className="bg-[var(--card-bg)] rounded-xl shadow-xl p-6 max-w-sm w-full border border-[var(--border-color)]">
            <h3 className="text-xl font-bold mb-4">Upload Questions</h3>
            <p className="text-sm text-[var(--text-muted)] mb-4">You selected <b>{pendingFile.name}</b>. Enter a name for this lecture:</p>
            <input 
              type="text" 
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-4 outline-none focus:border-[var(--accent-color)]" 
              value={uploadLectureName} 
              onChange={e => setUploadLectureName(e.target.value)} 
              autoFocus
            />
            <p className="text-sm text-[var(--text-muted)] mb-2">Enter a source name (Optional):</p>
            <input 
              type="text" 
              placeholder="e.g. Past Papers, Book A"
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-4 outline-none focus:border-[var(--accent-color)]" 
              value={uploadSourceName} 
              onChange={e => setUploadSourceName(e.target.value)} 
            />
            <label className="flex items-center gap-2 mb-6 cursor-pointer text-sm">
              <input 
                type="checkbox" 
                checked={isFlashcardUpload}
                onChange={e => { setIsFlashcardUpload(e.target.checked); }}
              />
              Upload as Flashcards (separated by ;)
            </label>
            <div className="flex justify-end gap-3">
              <button 
                onClick={() => setPendingFile(null)} 
                className="px-4 py-2 text-sm border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] transition-colors"
               >
                 Cancel
               </button>
               <button 
                 onClick={processUpload} 
                 className="px-4 py-2 text-sm bg-[var(--accent-color)] text-white rounded hover:bg-[var(--accent-hover)] transition-colors"
               >
                 Upload
               </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Question Modal */}
      {editingQ && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 text-[var(--text-color)]">
          <div className="bg-[var(--card-bg)] rounded-xl shadow-xl p-6 max-w-2xl w-full border border-[var(--border-color)] max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold mb-4">Edit Question</h3>
            
            <label className="block text-sm font-semibold mb-1">Question Text</label>
            <textarea 
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-4 outline-none focus:border-[var(--accent-color)] min-h-[100px]" 
              value={editFormData.question}
              onChange={e => setEditFormData(p => ({...p, question: e.target.value}))}
            />

            <label className="block text-sm font-semibold mb-1">Options (One per line)</label>
            <textarea 
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-4 outline-none focus:border-[var(--accent-color)] min-h-[120px]" 
              value={editFormData.options}
              onChange={e => setEditFormData(p => ({...p, options: e.target.value}))}
            />

            <label className="block text-sm font-semibold mb-1">Correct Answer Index (0 = A, 1 = B)</label>
            <input 
              type="number" 
              min="0"
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-6 outline-none focus:border-[var(--accent-color)]" 
              value={editFormData.correctIdx} 
              onChange={e => setEditFormData(p => ({...p, correctIdx: parseInt(e.target.value) || 0}))} 
            />

            <div className="flex justify-end gap-3">
              <button 
                onClick={() => setEditingQ(null)} 
                className="px-4 py-2 text-sm border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] transition-colors"
               >
                 Cancel
               </button>
               <button 
                 onClick={saveEditQuestion} 
                 className="px-4 py-2 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
               >
                 Save Changes
               </button>
            </div>
          </div>
        </div>
      )}

      {/* Random Quiz Modal */}
      {showQuizModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 text-[var(--text-color)]">
          <div className="bg-[var(--card-bg)] rounded-xl shadow-xl p-6 max-w-md w-full border border-[var(--border-color)] flex flex-col max-h-[90vh]">
            <h3 className="text-xl font-bold mb-4">Generate Random Quiz</h3>
            
            <label className="block text-sm font-semibold mb-2">Sources to Include</label>
            <div className="border border-[var(--border-color)] rounded p-2 mb-4 overflow-y-auto min-h-[100px] max-h-[250px] flex flex-col gap-1">
              <label className="flex items-center gap-2 text-sm p-1 hover:bg-[var(--bg-color)] rounded cursor-pointer">
                <input 
                  type="checkbox" 
                  checked={quizSources.length === lectures.reduce((acc, l) => acc + l.sources.length, 0) && lectures.length > 0}
                  onChange={(e) => {
                    if (e.target.checked) {
                      const all: string[] = [];
                      lectures.forEach(l => l.sources.forEach(s => all.push(`${l.name}:::${s.sourceName}`)));
                      setQuizSources(all);
                    } else {
                      setQuizSources([]);
                    }
                  }}
                />
                <span className="font-bold">Select All</span>
              </label>
              {lectures.map((l) => {
                const allSourcesForLecture = l.sources.map(s => `${l.name}:::${s.sourceName}`);
                const isAllSelected = allSourcesForLecture.every(s => quizSources.includes(s));
                const isSomeSelected = allSourcesForLecture.some(s => quizSources.includes(s));
                
                return (
                  <div key={l.name} className="flex flex-col gap-1 mb-2">
                    <label className="flex items-center gap-2 text-sm p-1 hover:bg-[var(--bg-color)] rounded cursor-pointer font-bold border-t border-[var(--border-color)] pt-2 mt-1">
                      <input 
                        type="checkbox" 
                        checked={isAllSelected && allSourcesForLecture.length > 0}
                        ref={input => {
                          if (input) input.indeterminate = isSomeSelected && !isAllSelected;
                        }}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          if (checked) {
                            setQuizSources(prev => Array.from(new Set([...prev, ...allSourcesForLecture])));
                          } else {
                            setQuizSources(prev => prev.filter(s => !allSourcesForLecture.includes(s)));
                          }
                        }}
                      />
                      <span className="truncate">{l.name} <span className="text-[var(--text-muted)] text-xs">({l.totalCount})</span></span>
                    </label>
                    {l.sources.map(src => {
                      const srcKey = `${l.name}:::${src.sourceName}`;
                      return (
                        <label key={srcKey} className="flex items-center gap-2 text-sm p-1 ml-6 hover:bg-[var(--bg-color)] rounded cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={quizSources.includes(srcKey)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setQuizSources(prev => checked ? [...prev, srcKey] : prev.filter(s => s !== srcKey));
                            }}
                          />
                          <span className="truncate">{src.sourceName} <span className="text-[var(--text-muted)] text-xs">({src.count})</span></span>
                        </label>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <label className="block text-sm font-semibold mb-1">Number of Questions</label>
            <input 
              type="number" 
              min="1"
              max={allQuestions.filter(q => quizSources.includes(`${q.lectureName}:::${q.source || 'Default'}`)).length || 1}
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-6 outline-none focus:border-[var(--accent-color)]" 
              value={quizCount} 
              onChange={e => setQuizCount(parseInt(e.target.value) || 10)} 
            />
            <div className="text-xs text-[var(--text-muted)] mt-[-16px] mb-4">
              Available questions: {allQuestions.filter(q => quizSources.includes(`${q.lectureName}:::${q.source || 'Default'}`)).length}
            </div>

            <div className="flex justify-end gap-3 mt-auto">
              <button 
                onClick={() => setShowQuizModal(false)} 
                className="px-4 py-2 text-sm border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] transition-colors"
               >
                 Cancel
               </button>
               <button 
                 onClick={() => {
                   const sourceQs = allQuestions.filter(q => quizSources.includes(`${q.lectureName}:::${q.source || 'Default'}`));
                   if (sourceQs.length === 0) return;
                   // Fisher-Yates shuffle
                   const shuffled = [...sourceQs];
                   for(let i = shuffled.length - 1; i > 0; i--) {
                      const j = Math.floor(Math.random() * (i + 1));
                      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                   }
                   setQuizQuestions(shuffled.slice(0, Math.min(quizCount, sourceQs.length)));
                   setIsLibraryView(false);
                   setCurrentLecture(null);
                   setCurrentSource(null);
                   setShowQuizModal(false);
                 }} 
                 className="px-4 py-2 text-sm bg-[var(--accent-color)] text-white rounded hover:bg-[var(--accent-hover)] transition-colors disabled:opacity-50"
                 disabled={quizSources.length === 0}
               >
                 Generate
               </button>
            </div>
          </div>
        </div>
      )}

      {/* Progress Modal */}
      {showProgressModal && (
        <div className="fixed inset-0 bg-black/50 flex flex-col items-center justify-center z-[100] p-4 text-[var(--text-color)]">
          <div className="bg-[var(--card-bg)] rounded-xl shadow-xl p-6 max-w-md w-full border border-[var(--border-color)]">
            <div className="flex justify-between items-center mb-6">
              <h3 className="text-xl font-bold flex items-center gap-2">
                📈 Learning Progress
              </h3>
              <button 
                onClick={() => setShowProgressModal(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-color)]"
              >
                ✕
              </button>
            </div>
            
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div className="bg-[var(--bg-color)] p-4 rounded-lg border border-[var(--border-color)] text-center">
                <div className="text-3xl font-bold mb-1">{progressStats.solved}</div>
                <div className="text-sm text-[var(--text-muted)]">Questions Solved</div>
              </div>
              <div className="bg-[var(--bg-color)] p-4 rounded-lg border border-[var(--border-color)] text-center flex flex-col justify-center">
                <div className="text-sm font-bold text-green-600 mb-1">
                  ✅ {progressStats.correct} Correct
                </div>
                <div className="text-sm font-bold text-red-600">
                  ❌ {progressStats.wrong} Wrong
                </div>
              </div>
            </div>

            <div className="flex justify-between items-center mb-4">
              <div className="text-sm font-semibold">
                Accuracy: {progressStats.solved > 0 ? Math.round((progressStats.correct / progressStats.solved) * 100) : 0}%
              </div>
              <div className="text-sm text-[var(--text-muted)]">
                {allQuestions.length - progressStats.solved} Remaining
              </div>
            </div>

            {progressStats.wrong > 0 && (
              <div className="mt-8 border-t border-[var(--border-color)] pt-6">
                <h4 className="font-bold mb-2">Mastery Training</h4>
                <p className="text-sm text-[var(--text-muted)] mb-4">
                  You have {progressStats.wrong} tricky questions to master. Retrain them to reach 100% accuracy.
                </p>
                <button 
                  onClick={() => {
                    // Clear previous answers for these wrong questions
                    const newAnswers = { ...selectedAnswers };
                    progressStats.wrongQs.forEach(q => {
                      delete newAnswers[q.id];
                    });
                    setSelectedAnswers(newAnswers);

                    // Shuffle wrong questions and start a quiz with them
                    const shuffled = [...progressStats.wrongQs];
                    for(let i = shuffled.length - 1; i > 0; i--) {
                       const j = Math.floor(Math.random() * (i + 1));
                       [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                    }
                    setQuizQuestions(shuffled);
                    setIsLibraryView(false);
                    setCurrentLecture(null);
                    setShowProgressModal(false);
                  }} 
                  className="w-full px-4 py-2 text-sm bg-indigo-600 text-white rounded font-bold hover:bg-indigo-700 transition-colors"
                >
                  🚀 Retrain Wrong Questions
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Conform/Alert Modal */}
      {confirmState && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4 text-[var(--text-color)]">
          <div className="bg-[var(--card-bg)] rounded-xl shadow-xl p-6 max-w-sm w-full border border-[var(--border-color)] text-center">
            <h3 className={`text-lg font-bold mb-2 ${confirmState.action ? 'text-red-500' : 'text-[var(--text-color)]'}`}>
              {confirmState.action ? 'Are you sure?' : 'Notice'}
            </h3>
            <p className="text-sm mb-6">{confirmState.message}</p>
            <div className="flex justify-center gap-3">
              {confirmState.action ? (
                <>
                  <button 
                    onClick={() => setConfirmState(null)} 
                    className="px-4 py-2 text-sm border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] transition-colors"
                  >
                    Cancel
                  </button>
                  <button 
                    onClick={confirmState.action} 
                    className="px-4 py-2 text-sm bg-red-500 text-white rounded hover:bg-red-600 transition-colors"
                  >
                    Confirm
                  </button>
                </>
              ) : (
                <button 
                  onClick={() => setConfirmState(null)} 
                  className="px-4 py-2 text-sm bg-[var(--accent-color)] text-white rounded hover:bg-[var(--accent-hover)] transition-colors"
                >
                  OK
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
