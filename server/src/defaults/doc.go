// Package defaults loads the consolidated application defaults from
// defaults/ (defines + configs).
//
// This file is the one place base prompt text lives: the chat package
// appends universe/character/chat text to it, and new user profiles are
// seeded from the user block. Keep it free of duplicated Go constants.
package defaults
