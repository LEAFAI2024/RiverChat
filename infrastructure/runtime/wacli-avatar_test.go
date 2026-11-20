package main

import (
	"errors"
	"testing"
)

func TestUnavailableProfilePicture(t *testing.T) {
	for _, message := range []string{
		"that user or group does not have a profile picture",
		"the user has hidden their profile picture from you",
	} {
		t.Run(message, func(t *testing.T) {
			if !isUnavailableProfilePicture(errors.New(message)) {
				t.Fatalf("expected known unavailable-picture response to be isolated")
			}
		})
	}
}

func TestUnavailableProfilePictureDoesNotMaskOtherProviderErrors(t *testing.T) {
	for _, err := range []error{
		nil,
		errors.New("connection reset"),
		errors.New("profile picture request timed out"),
	} {
		if isUnavailableProfilePicture(err) {
			t.Fatalf("unexpectedly treated provider error %v as an unavailable picture", err)
		}
	}
}
