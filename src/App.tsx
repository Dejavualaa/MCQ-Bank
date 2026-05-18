/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, ChangeEvent, useMemo } from 'react';
import { 
  BookOpen, Library, Upload, Trash2, Search, Moon, Sun, 
  Download, Plus, Minus, Star, LogIn, LogOut
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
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
  const [baseFontSize, setBaseFontSize] = useState(() => {
    const saved = localStorage.getItem('myZoom');
    return saved ? parseInt(saved) : 16;
  });
  const [isDarkMode, setIsDarkMode] = useState(() => {
    const saved = localStorage.getItem('theme');
    return saved === 'dark';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>(() => {
    const saved = localStorage.getItem('mySelectedAnswers');
    return saved ? JSON.parse(saved) : {};
  });
  const [currentLecture, setCurrentLecture] = useState<string | null>(null);
  const [isCloudLoaded, setIsCloudLoaded] = useState(false);
  
  // Quiz Generator States
  const [quizQuestions, setQuizQuestions] = useState<MCQ[] | null>(null);
  const [showQuizModal, setShowQuizModal] = useState(false);
  const [quizLectures, setQuizLectures] = useState<string[]>([]);
  const [quizCount, setQuizCount] = useState<number>(10);
  
  // Custom Modal States (replacing window.prompt/confirm/alert)
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [uploadLectureName, setUploadLectureName] = useState("");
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
          indexInLecture: data.indexInLecture || 0,
          createdAt: data.createdAt // Keep reference for sorting
        });
      });
      
      // Sort client-side: 
      // 1. By lecture name
      // 2. By indexInLecture
      // 3. By createdAt (to handle appends to same lecture)
      qs.sort((a, b) => {
        if (a.lectureName !== b.lectureName) {
          return a.lectureName.localeCompare(b.lectureName);
        }
        if (a.indexInLecture !== b.indexInLecture) {
          return a.indexInLecture - b.indexInLecture;
        }
        // Timestamp might be null for pending local writes
        const timeA = (a as any).createdAt?.toMillis?.() || 0;
        const timeB = (b as any).createdAt?.toMillis?.() || 0;
        return timeA - timeB;
      });

      setAllQuestions(qs);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'questions');
    });
    return () => unsubscribe();
  }, []);

  // Theme and UI initialization
  useEffect(() => {
    if (isDarkMode) {
      document.body.setAttribute('data-theme', 'dark');
    }
    document.documentElement.style.setProperty('--base-font-size', `${baseFontSize}px`);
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
    }).catch(console.error);
    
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

  // Persistence for UI preferences
  useEffect(() => {
    localStorage.setItem('myZoom', baseFontSize.toString());
    document.documentElement.style.setProperty('--base-font-size', `${baseFontSize}px`);
  }, [baseFontSize]);

  const toggleDarkMode = () => {
    const nextValue = !isDarkMode;
    setIsDarkMode(nextValue);
    if (nextValue) {
      document.body.setAttribute('data-theme', 'dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.body.removeAttribute('data-theme');
      localStorage.setItem('theme', 'light');
    }
  };

  const changeZoom = (step: number) => {
    setBaseFontSize(prev => Math.max(12, Math.min(24, prev + step)));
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
    if (opts.length < 2) {
      setConfirmState({ message: "Must have at least two options." });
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

  const parseText = (text: string, lectureName: string) => {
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
    setUploadLectureName(file.name.replace(/\.[^/.]+$/, ""));
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const processUpload = () => {
    if (!pendingFile) return;

    const nameToUse = uploadLectureName.trim() || pendingFile.name.replace(/\.[^/.]+$/, "");
    const exists = lectures.some(([name]) => name === nameToUse);
    
    const doUpload = () => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const text = e.target?.result as string;
          const newQuestions = parseText(text, nameToUse);
          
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

  const lectures = useMemo(() => {
    const source = isLibraryView ? savedLibrary : allQuestions;
    const counts: Record<string, number> = {};
    source.forEach(q => {
      counts[q.lectureName] = (counts[q.lectureName] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  }, [allQuestions, savedLibrary, isLibraryView]);

  const filteredQuestions = useMemo(() => {
    let source = quizQuestions ? quizQuestions : (isLibraryView ? savedLibrary : allQuestions);
    if (!quizQuestions && currentLecture) {
      source = source.filter(q => q.lectureName === currentLecture);
    }

    if (!searchQuery.trim()) return source;
    const queryStr = searchQuery.toLowerCase();
    return source.filter(q => 
      q.question.toLowerCase().includes(queryStr) || 
      q.options.some(opt => opt.toLowerCase().includes(queryStr))
    );
  }, [allQuestions, savedLibrary, isLibraryView, searchQuery, currentLecture, quizQuestions]);

  const triggerDownload = (content: string, filename: string) => {
    const blob = new Blob(['\ufeff', content], { type: 'application/msword' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadWord = () => {
    const qArray = isLibraryView ? savedLibrary : allQuestions;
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

    let qNum = 1;
    Object.entries(groupedQs).forEach(([lectureName, questions]) => {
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
    triggerDownload(content, (isLibraryView ? 'Saved_Library' : 'My_Exam') + '.doc');
  };

  const downloadRapidNotes = () => {
    const qArray = isLibraryView ? savedLibrary : allQuestions;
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

    let qNum = 1;
    Object.entries(groupedQs).forEach(([lectureName, questions]) => {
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
    triggerDownload(content, 'Rapid_Review_Notes.doc');
  };

  const renderCard = (mcq: MCQ) => {
    const selectedIdx = selectedAnswers[mcq.id];
    const isAnswered = selectedIdx !== undefined;
    const isSaved = savedLibrary.some(q => q.id === mcq.id);

    return (
      <div key={mcq.id} className="bg-[var(--card-bg)] border border-[var(--border-color)] rounded-lg p-6 mb-5 relative group">
        <div className="flex justify-between items-start mb-4">
          <div className="font-semibold whitespace-pre-wrap w-[90%] text-[var(--text-color)]">
            {mcq.question}
          </div>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <div className="flex gap-1 mr-2 bg-[var(--bg-color)] p-1 rounded border border-[var(--border-color)]">
                <button 
                  onClick={() => editQuestionInit(mcq)}
                  className="p-1 hover:bg-[var(--accent-color)] hover:text-white rounded transition-colors text-xs flex items-center gap-1"
                  title="Edit Question"
                >
                  <Plus size={12} /> Edit
                </button>
                <button 
                  onClick={() => deleteQuestion(mcq.id)}
                  className="p-1 hover:bg-red-500 hover:text-white rounded transition-colors text-xs flex items-center gap-1 text-red-500"
                  title="Delete Question"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )}
            <button 
              onClick={() => toggleBookmark(mcq)}
              className={`border-none bg-none text-2xl cursor-pointer transition-colors leading-none ${isSaved ? 'text-[#f59e0b]' : 'text-[var(--text-muted)]'}`}
            >
              {isSaved ? '★' : '☆'}
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {mcq.options.map((opt, idx) => {
            const isCorrect = idx === mcq.correctAnswer;
            const isSelected = idx === selectedIdx;
            
            let statusClass = "";
            if (isAnswered) {
              if (isCorrect) statusClass = "bg-[var(--correct-bg)] border-[var(--correct-border)] text-[var(--correct-text)]";
              else if (isSelected) statusClass = "bg-[var(--incorrect-bg)] border-[var(--incorrect-border)] text-[var(--incorrect-text)]";
            }

            return (
              <label 
                key={idx}
                className={`flex items-start gap-0 p-3 border border-[var(--border-color)] rounded-md cursor-pointer transition-all hover:bg-[var(--bg-color)] ${statusClass}`}
              >
                <input 
                  type="radio" 
                  name={`q-${mcq.id}`}
                  className="hidden"
                  disabled={isAnswered}
                  checked={isSelected}
                  onChange={() => setSelectedAnswers(prev => ({ ...prev, [mcq.id]: idx }))}
                />
                <span className="flex-grow">
                  <span className={`inline-flex items-center justify-center rounded-sm font-semibold mr-3`}>
                    {letters[idx]}
                  </span>
                  {opt}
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
                onClick={() => fileInputRef.current?.click()}
              >
                📁 Upload Qs
              </button>
              <input type="file" ref={fileInputRef} className="hidden" accept=".txt" onChange={handleFileUpload} />
              
              <button 
                className="border border-[var(--border-color)] py-1.5 px-3 rounded text-sm hover:bg-[var(--bg-color)] transition-colors"
                onClick={clearExam}
              >
                🗑 Clear Qs
              </button>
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
              setQuizLectures(lectures.map(l => l[0]));
              setShowQuizModal(true);
            }}
          >
            🎲 Random Quiz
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
          
          <div className="flex items-center">
            <button className="border border-[var(--border-color)] p-1.5 px-3 rounded-l hover:bg-[var(--bg-color)] text-sm" onClick={() => changeZoom(-1)}>A-</button>
            <button className="border border-[var(--border-color)] p-1.5 px-3 border-l-0 rounded-r hover:bg-[var(--bg-color)] text-sm" onClick={() => changeZoom(1)}>A+</button>
          </div>

          <button className="p-2 border border-[var(--border-color)] rounded hover:bg-[var(--bg-color)] text-lg leading-none" onClick={toggleDarkMode}>
            🌗
          </button>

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

      <div className="flex min-h-[calc(100vh-64px)]">
        <aside className="w-64 bg-[var(--nav-bg)] border-r border-[var(--border-color)] shrink-0 hidden md:block overflow-y-auto max-h-[calc(100vh-64px)] sticky top-[64px]">
          <div className="p-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-4">
              Lectures
            </h3>
            <div className="flex flex-col gap-1">
              <button 
                onClick={() => { setCurrentLecture(null); setQuizQuestions(null); }}
                className={`text-left px-3 py-2 rounded-md transition-colors text-sm font-medium flex justify-between items-center ${!currentLecture && !quizQuestions ? 'bg-[var(--accent-color)] text-white' : 'hover:bg-[var(--bg-color)]'}`}
              >
                <span>Full Bank</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded ${!currentLecture && !quizQuestions ? 'bg-white/20' : 'bg-[var(--bg-color)] text-[var(--text-muted)]'}`}>
                  {isLibraryView ? savedLibrary.length : allQuestions.length}
                </span>
              </button>
              
              {lectures.map(([name, count]) => (
                <div key={name} className="group relative">
                  <button 
                    onClick={() => { setCurrentLecture(name); setQuizQuestions(null); setIsLibraryView(false); }}
                    className={`w-full text-left px-3 py-2 rounded-md transition-colors text-sm font-medium flex justify-between items-center ${currentLecture === name && !quizQuestions ? 'bg-[var(--accent-color)] text-white' : 'hover:bg-[var(--bg-color)]'}`}
                  >
                    <span className="truncate mr-2">{name}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${currentLecture === name && !quizQuestions ? 'bg-white/20' : 'bg-[var(--bg-color)] text-[var(--text-muted)]'}`}>
                      {count}
                    </span>
                  </button>
                  {isAdmin && (
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteLecture(name);
                      }}
                      className="absolute right-[-8px] top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 p-1 text-red-500 hover:bg-red-50 rounded transition-opacity"
                      title="Delete Lecture"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}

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

        <main className="flex-grow p-5 py-5 pb-20 max-w-[1000px]">
          <h2 className="text-2xl font-bold mb-5 border-b-2 border-[var(--border-color)] pb-2.5 flex items-center gap-3">
            {quizQuestions ? "🎲 Random Quiz" : (isLibraryView ? "Saved Library" : "Main Question Bank")}
            {currentLecture && !quizQuestions && (
              <span className="text-sm font-normal text-[var(--text-muted)] bg-[var(--bg-color)] px-2 py-0.5 rounded">
                {currentLecture}
              </span>
            )}
          </h2>

          <div className="flex flex-col gap-0">
            {filteredQuestions.length > 0 ? (
              filteredQuestions.map(renderCard)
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
            <p className="text-sm text-[var(--text-muted)] mb-4">You selected <b>{pendingFile.name}</b>. Enter a name for this lecture/test:</p>
            <input 
              type="text" 
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-6 outline-none focus:border-[var(--accent-color)]" 
              value={uploadLectureName} 
              onChange={e => setUploadLectureName(e.target.value)} 
              autoFocus
            />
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
            
            <label className="block text-sm font-semibold mb-2">Lectures to Include</label>
            <div className="border border-[var(--border-color)] rounded p-2 mb-4 overflow-y-auto min-h-[100px] max-h-[250px] flex flex-col gap-1">
              <label className="flex items-center gap-2 text-sm p-1 hover:bg-[var(--bg-color)] rounded cursor-pointer">
                <input 
                  type="checkbox" 
                  checked={quizLectures.length === lectures.length && lectures.length > 0}
                  onChange={(e) => {
                    if (e.target.checked) setQuizLectures(lectures.map(l => l[0]));
                    else setQuizLectures([]);
                  }}
                />
                <span className="font-bold">Select All</span>
              </label>
              {lectures.map(([name, count]) => (
                <label key={name} className="flex items-center gap-2 text-sm p-1 hover:bg-[var(--bg-color)] rounded cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={quizLectures.includes(name)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setQuizLectures(prev => checked ? [...prev, name] : prev.filter(l => l !== name));
                    }}
                  />
                  <span className="truncate">{name} <span className="text-[var(--text-muted)] text-xs">({count})</span></span>
                </label>
              ))}
            </div>

            <label className="block text-sm font-semibold mb-1">Number of Questions</label>
            <input 
              type="number" 
              min="1"
              max={allQuestions.filter(q => quizLectures.includes(q.lectureName)).length || 1}
              className="w-full border border-[var(--border-color)] bg-[var(--bg-color)] text-[var(--text-color)] p-2 rounded mb-6 outline-none focus:border-[var(--accent-color)]" 
              value={quizCount} 
              onChange={e => setQuizCount(parseInt(e.target.value) || 10)} 
            />
            <div className="text-xs text-[var(--text-muted)] mt-[-16px] mb-4">
              Available questions: {allQuestions.filter(q => quizLectures.includes(q.lectureName)).length}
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
                   const source = allQuestions.filter(q => quizLectures.includes(q.lectureName));
                   if (source.length === 0) return;
                   // Fisher-Yates shuffle
                   const shuffled = [...source];
                   for(let i = shuffled.length - 1; i > 0; i--) {
                      const j = Math.floor(Math.random() * (i + 1));
                      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                   }
                   setQuizQuestions(shuffled.slice(0, Math.min(quizCount, source.length)));
                   setIsLibraryView(false);
                   setCurrentLecture(null);
                   setShowQuizModal(false);
                 }} 
                 className="px-4 py-2 text-sm bg-[var(--accent-color)] text-white rounded hover:bg-[var(--accent-hover)] transition-colors disabled:opacity-50"
                 disabled={quizLectures.length === 0}
               >
                 Generate
               </button>
            </div>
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
